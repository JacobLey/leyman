import { exec } from 'node:child_process';
import { readFile, writeFile } from 'node:fs/promises';
import Path from 'node:path';
import { promisify } from 'node:util';
import { dir } from 'tmp-promise';
import { expect } from '@leyman/expect';
import { beforeEach, suite, test } from 'mocha-chain';

const execAsync = promisify(exec);

type Environment = Readonly<Record<string, string | undefined>>;
// eslint-disable-next-line n/no-process-env -- What the command needs to run, and to record its coverage
const { NODE_V8_COVERAGE, PATH } = process.env;
/**
 * An environment with none of the variables that say it is CI, whatever this test runs in.
 */
const withoutCi: Environment = { NODE_V8_COVERAGE, PATH };
const inCi: Environment = { ...withoutCi, CI: 'true' };

/**
 * Runs a command that must fail.
 *
 * @param command - shell command, expected to exit with an error
 * @returns its exit code and output
 */
const execFailure = async (
    command: string
): Promise<{ code: number; stderr: string; stdout: string }> => {
    const thrown: unknown = await expect(execAsync(command)).to.be.rejectedWith(Error);
    const { code, stderr, stdout } = thrown as { code: number; stderr: string; stdout: string };
    return { code, stderr, stdout };
};

suite('cli', () => {
    test('--help', async () => {
        const result = await execAsync('./bin.mjs --help');

        expect(result.stdout).to.contain('Read pre-generated content and write to file');
        expect(result.stderr).to.equal('');
    });

    test('--version', async () => {
        const result = await execAsync('./bin.mjs --version');

        expect(result.stdout).to.match(/^\d+\.\d+\.\d+\n$/v);
        expect(result.stderr).to.equal('');
    });

    suite('commands', () => {
        suite('default/load-populate-files', () => {
            test('success', async () => {
                const result = await execAsync(
                    './bin.mjs --cwd ./dist-test --ci --file-path ./data/in-sync.js'
                );

                expect(result.stdout).to.equal('');
                expect(result.stderr).to.equal('');
            });

            test('missing file path', async () => {
                const thrown: unknown = await expect(execAsync('./bin.mjs')).to.be.rejectedWith(
                    Error
                );
                expect(thrown)
                    .to.have.property('stderr')
                    .that.includes('Missing required argument: filePath');
            });

            test('unknown options', async () => {
                const thrown: unknown = await expect(
                    execAsync('./bin.mjs --filePath ignore --unknown --option')
                ).to.be.rejectedWith(Error);
                expect(thrown)
                    .to.have.property('stderr')
                    .that.includes('Unknown arguments: unknown, option');
            });

            test('check', async () => {
                expect(
                    await execFailure('./bin.mjs --file-path ./dist-test/data/out-of-sync.js')
                ).to.deep.equal({
                    code: 1,
                    stderr: [
                        'Files are out of date:',
                        String.raw`- ${Path.join(import.meta.dirname, '../../test/data/out-of-sync.txt')}: content-changed (line 1: expected "\u0001\u0002\u0003\u0004", found "This file is out of sync")`,
                        'To update them, run the same command with --write',
                        '',
                    ].join('\n'),
                    stdout: '',
                });
            });

            test('dry run', async () => {
                const { stderr, stdout } = await execAsync(
                    './bin.mjs --dry-run --file-path ./dist-test/data/not-populated.js'
                );

                expect(stdout).to.match(/^\/.+\/does-not-exist\.json: file-not-exist\n$/v);
                expect(stderr).to.equal('');
            });

            test('dry run of files that are up to date', async () => {
                const { stdout } = await execAsync(
                    './bin.mjs --cwd ./dist-test --dry-run --file-path ./data/in-sync.js'
                );

                expect(stdout).to.equal('');
            });

            suite('Whether to write', () => {
                const withStaleFile = beforeEach(async () => {
                    const { path: cwd, cleanup } = await dir({
                        prefix: 'load-populate-files-cli',
                        unsafeCleanup: true,
                    });
                    await Promise.all([
                        writeFile(
                            Path.join(cwd, 'files.mjs'),
                            "export default { filePath: 'a.txt', content: 'new' };"
                        ),
                        writeFile(Path.join(cwd, 'a.txt'), 'old'),
                    ]);
                    return {
                        cleanup,
                        contents: async () => readFile(Path.join(cwd, 'a.txt'), 'utf8'),
                        run: async (flags: string, env: Environment) =>
                            execAsync(`./bin.mjs --cwd ${cwd} --file-path files.mjs ${flags}`, {
                                env,
                            }),
                    };
                });
                withStaleFile.afterEach(async ({ cleanup }) => {
                    await cleanup();
                });

                for (const [where, env] of [
                    ['in CI', inCi],
                    ['outside of CI', withoutCi],
                ] as const) {
                    for (const flags of ['', '--check', '--ci']) {
                        withStaleFile.test(
                            `Checks with ${flags || 'no flag'} ${where}, and ends with how to write`,
                            async ({ contents, run }) => {
                                await expect(run(flags, env)).to.be.rejectedWith(
                                    /a\.txt: content-changed .+\nTo update them, run the same command with --write\n$/v
                                );

                                expect(await contents()).to.equal('old');
                            }
                        );
                    }

                    for (const flags of ['--write', '--no-check', '--no-ci']) {
                        withStaleFile.test(
                            `Writes with ${flags} ${where}`,
                            async ({ contents, run }) => {
                                await run(flags, env);

                                expect(await contents()).to.equal('new');
                            }
                        );
                    }

                    withStaleFile.test(
                        `Previews with --dry-run ${where}`,
                        async ({ contents, run }) => {
                            const { stdout } = await run('--dry-run', env);

                            expect(stdout).to.match(/^\/.+\/a\.txt: content-changed\n$/v);
                            expect(await contents()).to.equal('old');
                        }
                    );
                }

                withStaleFile.test('Refuses --cwd passed twice', async ({ contents, run }) => {
                    // `run` passes it too
                    const thrown: unknown = await expect(
                        run('--write --cwd .', withoutCi)
                    ).to.be.rejectedWith(Error);

                    expect(thrown)
                        .to.have.property('stderr')
                        .that.matches(
                            /^Invalid --cwd\nCaused by: TypeError: cwd must be a path or a URL, not \[ '.+', '\.' \]\n$/v
                        );
                    expect(await contents()).to.equal('old');
                });

                test('Says how to write a file that is missing', async () => {
                    const { stderr } = await execFailure(
                        './bin.mjs --file-path ./dist-test/data/not-populated.js'
                    );

                    expect(stderr).to.match(
                        /does-not-exist\.json: file-not-exist\nTo update them, run the same command with --write\n$/v
                    );
                });

                withStaleFile.test(
                    'Checks in CI with --unsafe-check-in-ci',
                    async ({ contents, run }) => {
                        await expect(run('--unsafe-check-in-ci', inCi)).to.be.rejectedWith(
                            'Files are out of date'
                        );

                        expect(await contents()).to.equal('old');
                    }
                );

                withStaleFile.test(
                    'Writes outside of CI with --unsafe-check-in-ci',
                    async ({ contents, run }) => {
                        await run('--unsafe-check-in-ci', withoutCi);

                        expect(await contents()).to.equal('new');
                    }
                );

                for (const flags of [
                    '--write --check',
                    '--write --ci',
                    '--unsafe-check-in-ci --write',
                    '--unsafe-check-in-ci --check',
                    '--unsafe-check-in-ci --ci',
                    '--unsafe-check-in-ci --no-check',
                    '--unsafe-check-in-ci --no-ci',
                ]) {
                    withStaleFile.test(`Refuses ${flags}`, async ({ contents, run }) => {
                        await expect(run(flags, withoutCi)).to.be.rejectedWith(
                            /mutually exclusive/v
                        );

                        expect(await contents()).to.equal('old');
                    });
                }
            });

            suite('failure', () => {
                test('Not found', async () => {
                    const { code, stderr } = await execFailure(
                        './bin.mjs --ci=false --file-path ./dist-test/data/does-not-exist.js'
                    );

                    expect(code).to.equal(1);
                    expect(stderr).to.match(
                        /^Could not read the files to populate\nCaused by: LoadPopulateFilesError: Config file not found: [^\n]+\nCaused by: Error: Cannot find module [^\n]+\n$/v
                    );
                    expect(stderr).to.contain(
                        `Config file not found: ${Path.resolve('./dist-test/data/does-not-exist.js')}\n`
                    );
                });

                test('File fails to load', async () => {
                    const thrown: unknown = await expect(
                        execAsync(
                            './bin.mjs --ci=false --file-path ./dist-test/data/throws-error.js'
                        )
                    ).to.be.rejectedWith(Error);
                    expect(thrown).to.have.property('message').that.includes("Can't load me!");
                });

                test('Invalid entries', async () => {
                    expect(
                        await execFailure(
                            './bin.mjs --ci=false --file-path ./dist-test/data/invalid-entries.js'
                        )
                    ).to.deep.equal({
                        code: 1,
                        stderr: [
                            'Could not read the files to populate',
                            `Caused by: LoadPopulateFilesError: The default export of ${Path.resolve('./dist-test/data/invalid-entries.js')} is not populate-files input (an object with filePath and content, or an array of them):`,
                            "- [0].content: must have required property 'content'",
                            '- [2].filePath: must be string',
                            '',
                        ].join('\n'),
                        stdout: '',
                    });
                });

                test('No default export', async () => {
                    expect(
                        await execFailure(
                            './bin.mjs --ci=false --file-path ./dist-test/data/named-export.js'
                        )
                    ).to.deep.equal({
                        code: 1,
                        stderr: [
                            'Could not read the files to populate',
                            `Caused by: LoadPopulateFilesError: ${Path.resolve('./dist-test/data/named-export.js')} has no default export, only files by name. Export the files to populate as its default: \`export default [...]\``,
                            '',
                        ].join('\n'),
                        stdout: '',
                    });
                });
            });
        });
    });
});
