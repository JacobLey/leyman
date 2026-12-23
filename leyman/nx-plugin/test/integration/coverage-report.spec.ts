import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import Os from 'node:os';
import Path from 'node:path';
import { promisify } from 'node:util';
import { expect } from '@leyman/expect';
import { beforeEach, suite } from 'mocha-chain';

const execFileAsync = promisify(execFile);

// Compiled to `dist-test/integration/`
const packageRoot = Path.join(import.meta.dirname, '../..');
const coverageReport = Path.join(packageRoot, 'scripts/coverage-report.sh');
const c8Config = Path.join(packageRoot, 'node_modules/@leyman/configs/c8rc.json');

/**
 * A source and what it compiles to: here the same JavaScript, with a source map of one mapping per line.
 *
 * @param name - path in `src/` and `dist/`, without its extension
 * @param lines - the module's lines
 * @returns the files, by path in the package
 */
const compiled = (name: string, lines: readonly string[]): Record<string, string> => {
    const up = '../'.repeat(name.split('/').length);
    const code = lines.join('\n');
    return {
        [`src/${name}.ts`]: code,
        [`dist/${name}.js`]: `${code}\n//# sourceMappingURL=${Path.basename(name)}.js.map\n`,
        [`dist/${name}.js.map`]: JSON.stringify({
            version: 3,
            sources: [`${up}src/${name}.ts`],
            names: [],
            mappings: ['AAAA', ...lines.slice(1).map(() => 'AACA')].join(';'),
        }),
    };
};

suite('leyman-coverage-report', () => {
    const withPackage = beforeEach(async () => {
        const root = await mkdtemp(Path.join(Os.tmpdir(), 'nx-plugin-coverage-'));
        const dir = Path.join(root, 'packages/a');
        const coverage = Path.join(root, '.coverage/project/a');
        const { env } = process;

        /**
         * Writes a package's files, runs its `test.js`, and checks the coverage of that.
         *
         * @param files - the text of each file, by path in the package
         * @param config - c8 config
         * @returns the exit code, the output, and each source reported on
         */
        const report = async (
            files: Readonly<Record<string, string>>,
            config = c8Config
        ): Promise<{ code: number; output: string; sources: string[] }> => {
            for (const [path, text] of Object.entries(files)) {
                await mkdir(Path.dirname(Path.join(dir, path)), { recursive: true });
                await writeFile(Path.join(dir, path), text);
            }
            await execFileAsync(process.execPath, ['test/run.js'], {
                cwd: dir,
                env: { ...env, NODE_V8_COVERAGE: Path.join(coverage, 'tmp/unit') },
            });
            let code = 0;
            let output: string;
            try {
                const { stdout, stderr } = await execFileAsync('bash', [coverageReport, config], {
                    cwd: dir,
                    env: { ...env, NX_WORKSPACE_ROOT: root, NX_TASK_TARGET_PROJECT: 'a' },
                });
                output = stdout + stderr;
            } catch (error) {
                const failed = error as { code: number; stdout: string; stderr: string };
                ({ code } = failed);
                output = failed.stdout + failed.stderr;
            }
            const lcov = await readFile(Path.join(coverage, 'report/lcov.info'), 'utf8');
            const sources = lcov
                .split('\n')
                .filter(line => line.startsWith('SF:'))
                .map(line => line.slice('SF:packages/a/'.length))
                .toSorted((a, b) => a.localeCompare(b));
            return { code, output, sources };
        };
        await mkdir(dir, { recursive: true });
        await writeFile(Path.join(dir, 'package.json'), JSON.stringify({ type: 'module' }));

        return { root, report };
    });

    withPackage.afterEach(async ({ root }) => {
        await rm(root, { recursive: true, force: true });
    });

    const index = compiled('index', ['export const double = x => x * 2;']);
    const callsDouble = "import { double } from '../dist/index.js';\ndouble(1);\n";

    withPackage.test('Passes when the tests reach everything', async ({ report }) => {
        const { code, sources } = await report({ ...index, 'test/run.js': callsDouble });

        expect(code).to.equal(0);
        expect(sources).to.deep.equal(['src/index.ts']);
    });

    withPackage.test('Fails on a source no test loads', async ({ report }) => {
        const { code, output, sources } = await report({
            ...index,
            ...compiled('lib/unused', [
                '// This opens no comment: /*',
                // Enough that trying every way to match them would never end
                `${'/** A comment. */ '.repeat(40)}//`,
                'export const unused = 1; /* The end. */',
            ]),
            'test/run.js': callsDouble,
        });

        expect(output).to.include('does not meet global threshold (100%)');
        expect(code).to.equal(1);
        expect(sources).to.deep.equal(['src/index.ts', 'src/lib/unused.ts']);
    });

    withPackage.test('Fails on a callback no test calls', async ({ report }) => {
        const callback = compiled('index', [
            'export const double = xs => xs.toSorted((a, b) => a - b).map(x => x * 2);',
        ]);
        const calling = (xs: string): string =>
            `import { double } from '../dist/index.js';\ndouble(${xs});\n`;

        const uncalled = await report({ ...callback, 'test/run.js': calling('[1]') });
        const called = await report({ ...callback, 'test/run.js': calling('[2, 1]') });

        expect(uncalled.output).to.include('Coverage for functions');
        expect(uncalled.code).to.equal(1);
        expect(called.code).to.equal(0);
    });

    withPackage.test('Accepts an uncalled callback under c8 ignore', async ({ report }) => {
        const { code } = await report({
            ...compiled('index', [
                'export const double = xs =>',
                '    /* c8 ignore next -- a test never sorts */',
                '    xs.toSorted((a, b) => a - b);',
            ]),
            'test/run.js': "import { double } from '../dist/index.js';\ndouble([1]);\n",
        });

        expect(code).to.equal(0);
    });

    withPackage.test('Leaves out a source that only declares types', async ({ report }) => {
        const types = compiled('lib/types', ['/** The options. */', 'export interface Options {}']);
        const { code, sources } = await report({
            ...index,
            ...types,
            'dist/lib/types.js':
                '/** The options. */ // eslint-disable-line\nexport { };\n\n//# sourceMappingURL=types.js.map',
            'test/run.js': callsDouble,
        });

        expect(code).to.equal(0);
        expect(sources).to.deep.equal(['src/index.ts']);
    });

    withPackage.test('Leaves out a project nested in this one', async ({ report }) => {
        const { code, sources } = await report({
            ...index,
            'nested/project.json': '{}',
            'nested/index.js': 'export const unused = 1;\n',
            'test/run.js': callsDouble,
        });

        expect(code).to.equal(0);
        expect(sources).to.deep.equal(['src/index.ts']);
    });

    withPackage.test('Takes a config that excludes nothing', async ({ report, root }) => {
        const config = Path.join(root, 'c8rc.json');
        await writeFile(
            config,
            JSON.stringify({
                reporter: ['lcovonly'],
                include: ['src/**'],
                'exclude-after-remap': true,
                extension: ['.js', '.ts'],
            })
        );

        const { code, sources } = await report(
            {
                ...index,
                'nested/project.json': '{}',
                'test/run.js': callsDouble,
            },
            config
        );

        expect(code).to.equal(0);
        expect(sources).to.deep.equal(['src/index.ts']);
    });
});
