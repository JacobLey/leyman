import type { Context } from 'mocha';
import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import Os from 'node:os';
import Path from 'node:path';
import { promisify } from 'node:util';
import { expect } from '@leyman/expect';
import { afterEach, beforeEach, suite } from 'mocha-chain';

const execFileAsync = promisify(execFile);

// Tests run from the package's directory
const bin = (name: string): string => Path.resolve('node_modules/.bin', name);

/**
 * Runs a command in `cwd`.
 *
 * @param cwd - where to run it
 * @param command - the executable
 * @param args - its arguments
 * @returns its exit code, and what it wrote to stdout and stderr
 */
const run = async (
    cwd: string,
    command: string,
    args: readonly string[]
): Promise<{ code: number; output: string }> => {
    try {
        const { stdout, stderr } = await execFileAsync(command, args, { cwd });
        return { code: 0, output: stdout + stderr };
    } catch (error) {
        const { code, stdout, stderr } = error as { code: number; stdout: string; stderr: string };
        return { code, output: stdout + stderr };
    }
};

/**
 * Writes files into `root`, creating their directories.
 *
 * @param root - the directory
 * @param files - each file's text by its path
 */
const write = async (root: string, files: Readonly<Record<string, string>>): Promise<void> => {
    for (const [path, text] of Object.entries(files)) {
        await mkdir(Path.dirname(Path.join(root, path)), { recursive: true });
        await writeFile(Path.join(root, path), text);
    }
};

// Called with `true` only, so the `return 2` branch is never covered
const partlyCovered = {
    'src/index.js':
        'export const f = x => {\n    if (x) {\n        return 1;\n    }\n    return 2;\n};\n',
    'test/run.js': "import { f } from '../src/index.js';\nf(true);\n",
};

suite('@leyman/configs on its own', () => {
    const roots: string[] = [];

    /**
     * A package in a temporary directory, with `@leyman/configs` and `@types/node` installed.
     */
    const withPackage = beforeEach(async () => {
        const root = await mkdtemp(Path.join(Os.tmpdir(), 'configs-standalone-'));
        roots.push(root);
        await write(root, {
            'package.json': JSON.stringify({ type: 'module', engines: { node: '>=22' } }),
        });
        for (const name of ['@leyman/configs', '@types/node']) {
            const installed = Path.join(root, 'node_modules', name);
            await mkdir(Path.dirname(installed), { recursive: true });
            await symlink(await realpath(Path.join('node_modules', name)), installed);
        }
        return { root };
    });

    afterEach(async () => {
        await Promise.all(
            roots.splice(0).map(async root => rm(root, { recursive: true, force: true }))
        );
    });

    suite('c8rc.json', () => {
        withPackage.test('Fails below 100% when passed to c8', async ({ root }) => {
            await write(root, partlyCovered);

            const { code, output } = await run(root, bin('c8'), [
                '-c',
                'node_modules/@leyman/configs/c8rc.json',
                'node',
                'test/run.js',
            ]);

            expect(output).to.include(
                'ERROR: Coverage for lines (83.33%) does not meet global threshold (100%)'
            );
            expect(code).to.equal(1);
        });

        withPackage.test('Fails below 100% when a .c8rc.json extends it', async ({ root }) => {
            await write(root, {
                ...partlyCovered,
                '.c8rc.json': JSON.stringify({
                    extends: './node_modules/@leyman/configs/c8rc.json',
                }),
            });

            const { code, output } = await run(root, bin('c8'), ['node', 'test/run.js']);

            expect(output).to.include('does not meet global threshold (100%)');
            expect(code).to.equal(1);
        });

        withPackage.test('Passes at 100%', async ({ root }) => {
            await write(root, {
                ...partlyCovered,
                'test/run.js': "import { f } from '../src/index.js';\nf(true);\nf(false);\n",
            });

            const { code } = await run(root, bin('c8'), [
                '-c',
                'node_modules/@leyman/configs/c8rc.json',
                'node',
                'test/run.js',
            ]);

            expect(code).to.equal(0);
        });
    });

    suite('mocharc.js', () => {
        const runMocha = async (
            root: string,
            spec: string,
            ...args: readonly string[]
        ): Promise<{ code: number; output: string }> => {
            await write(root, { 'test/index.spec.js': spec });
            return run(root, bin('mocha'), [
                '--config',
                'node_modules/@leyman/configs/mocharc.js',
                'test/index.spec.js',
                ...args,
            ]);
        };

        withPackage.test('Passes tests that pass', async ({ root }) => {
            const { code, output } = await runMocha(
                root,
                "it('a', async () => { await Promise.reject(new Error('caught')).catch(() => {}); });\n"
            );

            expect(output).to.include('1 passing').and.not.include('ended before');
            expect(code).to.equal(0);
        });

        // Each of these exits with 0 without the config
        const passesWithoutTheConfig = {
            'no tests': { spec: "describe('a', () => {});\n", message: 'No tests ran' },
            'a test narrowed by .only': {
                spec: "it.only('a', () => {});\nit('b', () => {});\n",
                message: '`.only` forbidden',
            },
            'a rejection nothing handles': {
                spec: "it('a', async () => {\n    void Promise.reject(new Error('lost'));\n    await new Promise(resolve => { setTimeout(resolve, 5); });\n});\n",
                message: 'Uncaught Error: lost',
            },
            'a process.exit()': {
                spec: "it('a', () => { process.exit(0); });\nit('b', () => {});\n",
                message: 'The process ended before Mocha finished',
            },
            'an await that never settles': {
                spec: "it('a', () => {});\nawait new Promise(() => {});\n",
                message: 'The process ended before Mocha finished',
            },
        };
        for (const [name, { spec, message }] of Object.entries(passesWithoutTheConfig)) {
            withPackage.test(`Fails on ${name}`, async ({ root }) => {
                const { code, output } = await runMocha(root, spec);

                expect(output).to.include(message);
                // Mocha itself exits with 7 when a test it already failed goes on to finish
                expect(code).to.be.above(0);
            });
        }

        withPackage.test('Fails on a --grep that matches nothing', async ({ root }) => {
            const { code, output } = await runMocha(root, "it('a', () => {});\n", '--grep', 'b');

            expect(output).to.include('No tests ran');
            expect(code).to.equal(1);
        });

        withPackage.test('Keeps the exit code of a process that fails', async ({ root }) => {
            const { code, output } = await runMocha(root, "it('a', () => { process.exit(3); });\n");

            expect(output).to.not.include('ended before');
            expect(code).to.equal(3);
        });
    });

    suite('Build', () => {
        const withSource = withPackage.beforeEach(async ({ root }) => {
            await write(root, {
                'tsconfig.json': JSON.stringify({
                    extends: '@leyman/configs/tsconfig.node-22.json',
                    compilerOptions: {
                        outDir: 'dist',
                        rootDir: 'src',
                        tsBuildInfoFile: 'dist/tsconfig.tsbuildinfo',
                    },
                    include: ['src'],
                }),
                'src/index.ts': 'export const double = (x: number): number => x * 2;\n',
            });
        });

        withSource.test(
            'SWC writes the JavaScript beside the declarations TypeScript writes',
            async ({ root }) => {
                const swc = await run(root, bin('swc'), [
                    'src',
                    '-d',
                    'dist',
                    '--strip-leading-paths',
                    '--config-file',
                    'node_modules/@leyman/configs/swcrc.jsonc',
                ]);
                const tsc = await run(root, bin('tsc'), ['-b', '.']);

                expect(swc.code).to.equal(0);
                expect(tsc).to.deep.equal({ code: 0, output: '' });
                expect(await readFile(Path.join(root, 'dist/index.js'), 'utf8')).to.include(
                    'export const double'
                );
                expect(await readFile(Path.join(root, 'dist/index.d.ts'), 'utf8')).to.include(
                    'export declare const double'
                );
            }
        );

        withSource.test(
            'TypeScript 6.0 builds the same declarations',
            async function (this: Context, { root }) {
                // TypeScript 6 compiles in JavaScript, several times slower than 7
                this.timeout(30_000);
                const declarations = Path.join(root, 'dist/index.d.ts');
                const tsc7 = await run(root, bin('tsc'), ['-b', '.']);
                const fromTsc7 = await readFile(declarations, 'utf8');
                // With its build info gone, TypeScript 6 builds everything again
                await rm(Path.join(root, 'dist'), { recursive: true });
                const tsc6 = await run(root, process.execPath, [
                    Path.resolve('node_modules/typescript-floor/bin/tsc'),
                    '-b',
                    '.',
                ]);

                expect(tsc7).to.deep.equal({ code: 0, output: '' });
                expect(tsc6).to.deep.equal({ code: 0, output: '' });
                expect(fromTsc7).to.include('export declare const double');
                expect(await readFile(declarations, 'utf8')).to.equal(fromTsc7);
            }
        );
    });
});
