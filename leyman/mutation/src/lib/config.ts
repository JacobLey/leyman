import type { Stryker } from '@stryker-mutator/core';
import { readFile, stat } from 'node:fs/promises';
import Path from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * The options StrykerJS takes.
 */
export type StrykerOptions = ConstructorParameters<typeof Stryker>[0];

/**
 * Thrown when a package can't be mutation tested as it is laid out.
 */
export class MutationConfigError extends Error {
    public override readonly name = 'MutationConfigError';
}

/**
 * The test suites a package may have, each compiled by `tsc-test` from `test/<suite>/` into `dist-test/<suite>/`.
 */
const suites = ['unit', 'integration'] as const;

/**
 * Leaves out of the sandbox what the build there writes again from `src/` and `test/`, so nothing stale (a module
 * since deleted) is imported.
 */
const rebuilt = ['/dist', '/dist-test'];

/**
 * StrykerJS runs are CPU heavy: four workers keep a run quick without taking over the machine.
 */
const defaultWorkers = 4;

/**
 * StrykerJS's mutant switching puts every mutant in the source at once, and that doesn't type-check, so the sandbox
 * builds with SWC alone, never `tsc`.
 */
const buildScript = fileURLToPath(new URL('../../scripts/build-sandbox.sh', import.meta.url));
const swcCompile = fileURLToPath(
    new URL('scripts/swc-compile.sh', import.meta.resolve('@leyman/nx-plugin/package.json'))
);
const mochaRunner = import.meta.resolve('@stryker-mutator/mocha-runner');

/**
 * Where a run of a package puts its sandbox and its reports.
 */
export interface MutationPaths {
    /**
     * StrykerJS's `tempDirName`: each run makes a `sandbox-*` directory in it, and deletes it after a run that
     * completes.
     */
    readonly sandboxes: string;
    /**
     * The HTML report, a page per source file showing each mutant and whether a test killed it.
     */
    readonly htmlReport: string;
    /**
     * The same results as JSON, in the mutation testing report schema.
     */
    readonly jsonReport: string;
}

/**
 * The paths a run of a package uses, all in a directory of its own under `tempRoot`, so none land in the package and
 * runs of two packages never share one.
 *
 * @param params - the package and where to put its run
 * @param params.packageName - the `name` in its `package.json`
 * @param params.tempRoot - the directory holding every package's runs, such as the OS's temporary directory
 * @returns the sandboxes' parent and the reports
 */
export const mutationPaths = ({
    packageName,
    tempRoot,
}: {
    readonly packageName: string;
    readonly tempRoot: string;
}): MutationPaths => {
    // A scope's `/` would nest a directory, so it's replaced as pnpm names its store entries
    const root = Path.join(tempRoot, 'leyman-mutation', packageName.replaceAll('/', '+'));
    return {
        sandboxes: Path.join(root, 'sandboxes'),
        htmlReport: Path.join(root, 'reports', 'mutation.html'),
        jsonReport: Path.join(root, 'reports', 'mutation.json'),
    };
};

/**
 * Whether a directory exists.
 *
 * @param directory - the path to check
 * @returns true when it is a directory
 */
const isDirectory = async (directory: string): Promise<boolean> => {
    try {
        const stats = await stat(directory);
        return stats.isDirectory();
    } catch {
        return false;
    }
};

/**
 * Whether a file exists.
 *
 * @param file - the path to check
 * @returns true when it is a file
 */
const isFile = async (file: string): Promise<boolean> => {
    try {
        const stats = await stat(file);
        return stats.isFile();
    } catch {
        return false;
    }
};

/**
 * The file names Biome looks for in each directory, in its order.
 */
const biomeConfigNames = ['biome.json', 'biome.jsonc'];

/**
 * The Biome config a package's files are formatted with when the package has none of its own: the nearest one in a
 * directory above it, as Biome itself searches upward from where it runs.
 *
 * Tests that format content (populate-files' check of a generated file, for one) get the workspace's style in the
 * package, but the sandbox is a copy of the package alone, under the temporary directory, where Biome would find no
 * config and use its defaults. The build gives the sandbox a config extending this one, so tests format alike in both.
 *
 * @param packageRoot - the package's directory
 * @returns the config's path, or null when the package has its own (copied with it) or none applies
 */
const inheritedBiomeConfig = async (packageRoot: string): Promise<string | null> => {
    for (let directory = packageRoot; ; ) {
        for (const name of biomeConfigNames) {
            const config = Path.join(directory, name);
            if (await isFile(config)) {
                return directory === packageRoot ? null : config;
            }
        }
        const parent = Path.dirname(directory);
        if (parent === directory) {
            return null;
        }
        directory = parent;
    }
};

/**
 * Reads the name in a package's `package.json`.
 *
 * @param packageRoot - the package's directory
 * @returns its name
 * @rejects {MutationConfigError} when it has no `package.json`, or one without a name
 */
const readPackageName = async (packageRoot: string): Promise<string> => {
    const packageJson = Path.join(packageRoot, 'package.json');
    let content: string;
    try {
        content = await readFile(packageJson, 'utf8');
    } catch (error) {
        throw new MutationConfigError(`No package.json in ${packageRoot}`, { cause: error });
    }
    const { name } = JSON.parse(content) as { name?: unknown };
    if (typeof name !== 'string') {
        throw new MutationConfigError(`${packageJson} has no name`);
    }
    return name;
};

/**
 * The StrykerJS options for a package, from its layout: it mutates `src/` and runs whichever of `test/unit/` and
 * `test/integration/` it has, compiled as `tsc-test` compiles them.
 *
 * The mocha runner always gives Mocha a timeout of 0 (no limit): a mutant that makes a test hang is ended by
 * StrykerJS's own timeout, from the time the tests took unmutated, and counted as detected.
 *
 * @param params - the package and how to run it
 * @param params.packageRoot - the package's directory, where StrykerJS must run
 * @param params.tempRoot - the directory holding every package's runs, such as the OS's temporary directory
 * @param params.mutate - files to mutate instead of all of `src/`, as StrykerJS's `mutate` takes them
 * (`src/lib/foo.ts`, or `src/lib/foo.ts:10-20` for a range of lines)
 * @param params.concurrency - test runner processes, 4 by default: fewer on a machine shared with other heavy work
 * @returns the options, and where the run puts its sandbox and reports
 * @rejects {MutationConfigError} when the package has no `package.json`, no name, or no test suite
 */
export const mutationConfig = async ({
    packageRoot,
    tempRoot,
    mutate = ['src/**/*.{ts,mts,cts}', '!src/**/*.d.{ts,mts,cts}'],
    concurrency: workers = defaultWorkers,
}: {
    readonly packageRoot: string;
    readonly tempRoot: string;
    readonly mutate?: readonly string[] | undefined;
    readonly concurrency?: number | undefined;
}): Promise<{ readonly options: StrykerOptions; readonly paths: MutationPaths }> => {
    const name = await readPackageName(packageRoot);

    const found = await Promise.all(
        suites.map(async suite =>
            (await isDirectory(Path.join(packageRoot, 'test', suite))) ? [suite] : []
        )
    );
    const specs = found.flat().map(suite => `dist-test/${suite}/**/*.spec.*js`);
    if (specs.length === 0) {
        throw new MutationConfigError(
            `${name} has no tests to run: neither test/unit/ nor test/integration/ exists`
        );
    }

    const paths = mutationPaths({ packageName: name, tempRoot });
    const biomeConfig = await inheritedBiomeConfig(packageRoot);
    return {
        options: {
            mutate: [...mutate],
            testRunner: 'mocha',
            plugins: [mochaRunner],
            coverageAnalysis: 'perTest',
            concurrency: workers,
            mochaOptions: {
                spec: specs,
                // The options above are the whole configuration, so a config file can't change a run
                'no-config': true,
                'no-package': true,
            },
            buildCommand: [
                `bash ${buildScript} ${Path.join(packageRoot, 'node_modules')} ${swcCompile}`,
                ...(biomeConfig === null ? [] : [biomeConfig]),
            ].join(' '),
            // The build links node_modules itself, since it needs the dependencies before StrykerJS would link them
            symlinkNodeModules: false,
            // StrykerJS rewrites the tsconfig it finds in the sandbox, loading `typescript` to do so. Nothing reads it
            // there, as the build is SWC alone, so it is pointed at a file that doesn't exist
            tsconfigFile: 'tsconfig.mutation-none.json',
            // StrykerJS otherwise adds `// @ts-nocheck` to every script it copies, writing it anew without its
            // executable bit, so a test running `./bin.mjs` fails. Nothing type-checks the sandbox, as above
            disableTypeChecks: false,
            tempDirName: paths.sandboxes,
            ignorePatterns: rebuilt,
            reporters: ['clear-text', 'progress', 'html', 'json'],
            clearTextReporter: { logTests: false, reportTests: false },
            htmlReporter: { fileName: paths.htmlReport },
            jsonReporter: { fileName: paths.jsonReport },
        },
        paths,
    };
};
