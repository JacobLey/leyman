import type { DirectoryResult } from 'tmp-promise';
import type { PrettierImport } from '#lib';
import { chmod, mkdir, readFile, writeFile } from 'node:fs/promises';
import Path from 'node:path';
import { dir } from 'tmp-promise';
import { bind, createContainer, createModule } from 'haywire';
import {
    Biome,
    biomePath,
    biomePathId,
    Formatter,
    formatterModule,
    Prettier,
    prettierImport,
    prettierImportId,
} from '#lib';

export const unformatted = {
    js: 'function f() {\nreturn 1;\n}\n',
    less: '.a {color:red}\n',
    md: '# Title\n\n*  item\n',
    frontmatter: '---\ndescription: A page\n---\n\n# Title\n',
    invalid: 'const x = {\n',
};

export const formatted = {
    biome: 'function f() {\n\treturn 1;\n}\n',
    prettier: 'function f() {\n  return 1;\n}\n',
    less: '.a {\n  color: red;\n}\n',
    md: '# Title\n\n- item\n',
};

const notInstalled = (): never => {
    throw new Error('Not installed');
};

/**
 * Choose how Biome is found.
 *
 * @param biome - whether Biome is installed, or the path of the executable to run as Biome
 * @returns the binding's factory
 */
const biomePathFactory = (biome: boolean | string): (() => string) => {
    if (typeof biome === 'string') {
        return () => biome;
    }
    return biome ? biomePath : notInstalled;
};

/**
 * Choose how Prettier is found.
 *
 * @param prettier - whether Prettier is installed, or the import to use for it
 * @returns the binding's factory
 */
const prettierImportFactory = (prettier: boolean | PrettierImport): (() => PrettierImport) => {
    if (typeof prettier === 'function') {
        return () => prettier;
    }
    return prettier ? prettierImport : notInstalled;
};

/**
 * Build formatters with real tools, optionally simulating that some are not installed.
 *
 * @param [installed] - which formatters are installed (default both)
 * @param [installed.biome] - biome is installed, or the path of an executable to run in its place
 * @param [installed.prettier] - prettier is installed, or the import to use for it
 * @returns formatter instances sharing a container
 */
export const createFormatters = ({
    biome = true,
    prettier = true,
}: {
    biome?: boolean | string;
    prettier?: boolean | PrettierImport;
} = {}): { biome: Biome; prettier: Prettier; formatter: Formatter } => {
    const container = createContainer(
        formatterModule.mergeModule(
            createModule(bind(biomePathId).withFactory(biomePathFactory(biome))).addBinding(
                bind(prettierImportId).withFactory(prettierImportFactory(prettier))
            )
        )
    );
    return {
        biome: container.get(Biome),
        prettier: container.get(Prettier),
        formatter: container.get(Formatter),
    };
};

/**
 * Write an executable that runs the installed Biome, but first exits with an error if any file passed is missing, as
 * Biome 2.6.9 and later do even with `--no-errors-on-unmatched`.
 *
 * @param directory - where to write it
 * @returns its path
 */
export const writeBiomeFailingOnMissingFiles = async (directory: string): Promise<string> => {
    const path = Path.join(directory, 'biome-failing-on-missing-files.mjs');
    await writeFile(
        path,
        [
            '#!/usr/bin/env node',
            "import { execFileSync } from 'node:child_process';",
            "import { existsSync } from 'node:fs';",
            'const args = process.argv.slice(2);',
            "const files = args.slice(args.indexOf('--') + 1);",
            'if (files.some(file => !existsSync(file))) {',
            "    console.error('fs/cantRead');",
            '    process.exit(1);',
            '}',
            `execFileSync(${JSON.stringify(biomePath())}, args, { stdio: 'inherit' });`,
            '',
        ].join('\n')
    );
    await chmod(path, 0o755);
    return path;
};

/**
 * An import of the real Prettier that counts how often it ran.
 *
 * @returns the import, and the count so far
 */
export const countPrettierImports = (): {
    importPrettier: PrettierImport;
    imports: () => number;
} => {
    let imports = 0;
    return {
        importPrettier: async () => {
            imports++;
            return prettierImport()();
        },
        imports: () => imports,
    };
};

/**
 * Write an executable to run in place of Biome, which reads its input and then answers as given.
 *
 * @param directory - where to write it
 * @param answer - what it answers with
 * @param answer.code - exit code
 * @param [answer.stdout] - what it prints to stdout, default its input
 * @param answer.stderr - what it prints to stderr
 * @returns its path
 */
export const writeFakeBiome = async (
    directory: string,
    { code, stdout, stderr }: { code: number; stdout?: string; stderr: string }
): Promise<string> => {
    const path = Path.join(directory, 'fake-biome.mjs');
    await writeFile(
        path,
        [
            '#!/usr/bin/env node',
            "import { readFileSync } from 'node:fs';",
            "const input = readFileSync(0, 'utf8');",
            `process.stdout.write(${stdout === undefined ? 'input' : JSON.stringify(stdout)});`,
            `process.stderr.write(${JSON.stringify(stderr)});`,
            `process.exitCode = ${code};`,
            '',
        ].join('\n')
    );
    await chmod(path, 0o755);
    return path;
};

/**
 * Write an executable to run in place of Biome, which only records the files it is given.
 *
 * @param directory - where to write it
 * @returns its path, and the files of each time it ran
 */
export const writeRecordingBiome = async (
    directory: string
): Promise<{ path: string; calls: () => Promise<string[][]> }> => {
    const path = Path.join(directory, 'recording-biome.mjs');
    const log = Path.join(directory, 'calls.jsonl');
    await writeFile(
        path,
        [
            '#!/usr/bin/env node',
            "import { appendFileSync } from 'node:fs';",
            "const files = process.argv.slice(process.argv.indexOf('--') + 1);",
            String.raw`appendFileSync(${JSON.stringify(log)}, JSON.stringify(files) + '\n');`,
            '',
        ].join('\n')
    );
    await chmod(path, 0o755);
    return {
        path,
        calls: async () => {
            const lines = await readFile(log, 'utf8');
            return lines
                .trimEnd()
                .split('\n')
                .map(line => JSON.parse(line) as string[]);
        },
    };
};

export interface TmpCwd {
    tmpDir: DirectoryResult;
    resolve: (path: string) => string;
    write: (path: string, content: string) => Promise<void>;
    read: (path: string) => Promise<string>;
    restore: () => Promise<void>;
}

/**
 * Create a temporary directory and make it the current working directory,
 * which is where formatter configuration is looked up from.
 * Intended for use as a `beforeEach` hook, paired with `restore()` in `afterEach`.
 *
 * @returns test context
 */
export const createTmpCwd = async (): Promise<TmpCwd> => {
    const originalCwd = process.cwd();
    const tmpDir = await dir({ prefix: 'format-file-', unsafeCleanup: true });
    process.chdir(tmpDir.path);

    const resolve = (path: string): string => Path.join(tmpDir.path, path);

    return {
        tmpDir,
        resolve,
        write: async (path, content) => {
            await mkdir(Path.dirname(resolve(path)), { recursive: true });
            await writeFile(resolve(path), content);
        },
        read: async path => readFile(resolve(path), 'utf8'),
        restore: async () => {
            process.chdir(originalCwd);
            await tmpDir.cleanup();
        },
    };
};
