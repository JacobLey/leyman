import { exec } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import Path from 'node:path';
import { promisify } from 'node:util';
import { expect } from '@leyman/expect';
import { beforeEach, suite, test } from 'mocha-chain';
import { barrel, createTmpDir, HEADER } from './lib/fixtures.js';

const execAsync = promisify(exec);

type Environment = Readonly<Record<string, string | undefined>>;
// eslint-disable-next-line n/no-process-env -- What the command needs to run, and to record its coverage
const { NODE_V8_COVERAGE, PATH } = process.env;
/**
 * An environment with none of the variables that say it is CI, whatever this test runs in.
 */
const withoutCi: Environment = { NODE_V8_COVERAGE, PATH };
const inCi: Environment = { ...withoutCi, CI: 'true' };

suite('cli', () => {
    test('--help', async () => {
        const result = await execAsync('./bin.mjs --help');

        expect(result.stdout).to.contain('Check index.ts barrel files, or write them with --write');
        expect(result.stderr).to.equal('');
    });

    test('--version', async () => {
        const result = await execAsync('./bin.mjs --version');

        expect(result.stdout).to.match(/^\d+\.\d+\.\d+\n$/v);
        expect(result.stderr).to.equal('');
    });

    suite('commands', () => {
        suite('default/barrel', () => {
            test('success', async () => {
                const result = await execAsync('./bin.mjs --dry-run --ignore=foo');

                expect(result.stdout).to.equal(
                    Path.join(import.meta.dirname, '../../test/data/wrong/index.ts\n')
                );
                expect(result.stderr).to.equal('');
            });

            test('unknown options', async () => {
                const thrown: unknown = await expect(
                    execAsync('./bin.mjs --unknown --option')
                ).to.be.rejectedWith(Error);
                expect(thrown)
                    .to.have.property('stderr')
                    .that.includes('Unknown arguments: unknown, option');
            });

            test('ci', async () => {
                const result = await execAsync('./bin.mjs --ci --ignore=**/wrong/**');

                expect(result.stdout).to.equal('');
                expect(result.stderr).to.equal('');
            });

            test('--check is an alias of --ci', async () => {
                const result = await execAsync('./bin.mjs --check --ignore=**/wrong/**');

                expect(result.stdout).to.equal('');
                expect(result.stderr).to.equal('');
            });

            test('The only command is the default one', async () => {
                const { bin } = JSON.parse(await readFile('./package.json', 'utf8')) as {
                    bin: unknown;
                };
                expect(bin).to.deep.equal({ barrelify: './bin.mjs' });

                await expect(execAsync('./bin.mjs barrel')).to.be.rejectedWith(
                    'Unknown argument: barrel'
                );
            });

            test('failure', async () => {
                const thrown: unknown = await expect(
                    execAsync('./bin.mjs --ci')
                ).to.be.rejectedWith(Error);
                expect(thrown)
                    .to.have.property('message')
                    .that.includes('Barrel files are out of date');
            });

            suite('Writes files', () => {
                const withTmpDir = beforeEach(createTmpDir);
                withTmpDir.afterEach(async ctx => {
                    await ctx.tmpDir.cleanup();
                });

                withTmpDir.test('Writes and logs updated files', async ctx => {
                    await ctx.writeFiles({ 'a.ts': '', 'index.ts': HEADER });

                    const result = await execAsync(`./bin.mjs --write --cwd ${ctx.tmpDir.path}`);

                    expect(result.stdout).to.equal(`${ctx.resolve('index.ts')}\n`);
                    expect(result.stderr).to.equal('');
                    expect(await ctx.read('index.ts')).to.equal(barrel("export * from './a.js';"));
                });

                withTmpDir.test('--exclude leaves files out of barrels', async ctx => {
                    await ctx.writeFiles({ 'a.ts': '', 'a.test.ts': '', 'index.ts': HEADER });

                    await execAsync(
                        `./bin.mjs --write --cwd ${ctx.tmpDir.path} --exclude '**/*.test.ts'`
                    );

                    expect(await ctx.read('index.ts')).to.equal(barrel("export * from './a.js';"));
                });

                withTmpDir.test('A misspelt marker fails without a stack', async ctx => {
                    await ctx.writeFiles({ 'index.ts': `${HEADER}: all` });

                    const thrown: unknown = await expect(
                        execAsync(`./bin.mjs --ci --cwd ${ctx.tmpDir.path}`)
                    ).to.be.rejectedWith(Error);
                    expect(thrown)
                        .to.have.property('stderr')
                        .that.matches(
                            /^The first line of a barrel must be .+\n.+index\.ts:1: .+\n$/v
                        );
                });

                withTmpDir.test('Finding no barrel fails without a stack', async ctx => {
                    await ctx.writeFiles({ 'empty/a.ts': '' });
                    const path = ctx.resolve('empty');
                    const thrown: unknown = await expect(
                        execAsync(`./bin.mjs --cwd ${path}`)
                    ).to.be.rejectedWith(Error);
                    expect(thrown).to.have.property(
                        'stderr',
                        `No barrel files in ${path}. If that is fine, run the same command with --unsafe-allow-none\n`
                    );

                    expect(
                        await execAsync(`./bin.mjs --cwd ${path} --unsafe-allow-none`)
                    ).to.deep.equal({ stdout: '', stderr: '' });
                });

                const withStaleFile = withTmpDir.beforeEach(async ctx => {
                    await ctx.writeFiles({ 'a.ts': '', 'index.ts': HEADER });
                    return {
                        ...ctx,
                        run: async (flags: string, env: Environment) =>
                            execAsync(`./bin.mjs --cwd ${ctx.tmpDir.path} ${flags}`, { env }),
                    };
                });

                for (const [where, env] of [
                    ['in CI', inCi],
                    ['outside of CI', withoutCi],
                ] as const) {
                    for (const flags of ['', '--check', '--ci', '--dry-run --check']) {
                        withStaleFile.test(
                            `Checks with ${flags || 'no flag'} ${where}, and ends with how to write`,
                            async ({ read, resolve, run }) => {
                                const thrown: unknown = await expect(
                                    run(flags, env)
                                ).to.be.rejectedWith(Error);

                                expect(thrown).to.deep.include({
                                    code: 1,
                                    stdout: `${resolve('index.ts')}\n`,
                                    stderr: 'Barrel files are out of date. To update them, run the same command with --write\n',
                                });
                                expect(await read('index.ts')).to.equal(HEADER);
                            }
                        );
                    }

                    for (const flags of ['--write', '--no-check', '--no-ci']) {
                        withStaleFile.test(
                            `Writes with ${flags} ${where}`,
                            async ({ read, run }) => {
                                await run(flags, env);

                                expect(await read('index.ts')).to.equal(
                                    barrel("export * from './a.js';")
                                );
                            }
                        );
                    }

                    withStaleFile.test(
                        `Previews with --dry-run ${where}`,
                        async ({ read, resolve, run }) => {
                            const { stdout } = await run('--dry-run', env);

                            expect(stdout).to.equal(`${resolve('index.ts')}\n`);
                            expect(await read('index.ts')).to.equal(HEADER);
                        }
                    );
                }

                withStaleFile.test(
                    'Checks in CI with --unsafe-check-in-ci',
                    async ({ read, run }) => {
                        await expect(run('--unsafe-check-in-ci', inCi)).to.be.rejectedWith(
                            'Barrel files are out of date'
                        );

                        expect(await read('index.ts')).to.equal(HEADER);
                    }
                );

                withStaleFile.test(
                    'Writes outside of CI with --unsafe-check-in-ci',
                    async ({ read, run }) => {
                        await run('--unsafe-check-in-ci', withoutCi);

                        expect(await read('index.ts')).to.equal(barrel("export * from './a.js';"));
                    }
                );

                withStaleFile.test('Refuses --cwd passed twice', async ({ read, run }) => {
                    // `run` passes it too
                    const thrown: unknown = await expect(
                        run('--write --cwd .', withoutCi)
                    ).to.be.rejectedWith(Error);

                    expect(thrown)
                        .to.have.property('stderr')
                        .that.matches(
                            /^Invalid --cwd\nCaused by: TypeError: cwd must be a path or a URL, not \[ '.+', '\.' \]\n$/v
                        );
                    expect(await read('index.ts')).to.equal(HEADER);
                });

                test('A missing --cwd fails without a stack', async () => {
                    const thrown: unknown = await expect(
                        execAsync('./bin.mjs --cwd /not/found')
                    ).to.be.rejectedWith(Error);

                    expect(thrown)
                        .to.have.property('stderr')
                        .that.matches(
                            /^Invalid --cwd\nCaused by: Error: Directory not found: \/not\/found\nCaused by: Error: ENOENT.+\n$/v
                        );
                });

                for (const flags of [
                    '--write --check',
                    '--write --ci',
                    '--unsafe-check-in-ci --write',
                    '--unsafe-check-in-ci --check',
                    '--unsafe-check-in-ci --ci',
                    '--unsafe-check-in-ci --no-check',
                    '--unsafe-check-in-ci --no-ci',
                ]) {
                    withStaleFile.test(`Refuses ${flags}`, async ({ read, run }) => {
                        await expect(run(flags, withoutCi)).to.be.rejectedWith(
                            /mutually exclusive/v
                        );

                        expect(await read('index.ts')).to.equal(HEADER);
                    });
                }
            });
        });
    });
});
