import { exec } from 'node:child_process';
import Path from 'node:path';
import { promisify } from 'node:util';
import { expect } from '@leyman/expect';
import { suite, test } from 'mocha-chain';

const execAsync = promisify(exec);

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

            test('ci', async () => {
                expect(
                    await execFailure('./bin.mjs --ci --file-path ./dist-test/data/out-of-sync.js')
                ).to.deep.equal({
                    code: 1,
                    stderr: [
                        'Files are out of date. Run load-populate-files without --ci to update them',
                        String.raw`Caused by: PopulateFilesCheckError: File ${Path.join(import.meta.dirname, '../../test/data/out-of-sync.txt')} not up to date. Reason: content-changed (line 1: expected "\u0001\u0002\u0003\u0004", found "This file is out of sync")`,
                        '',
                    ].join('\n'),
                    stdout: '',
                });
            });

            test('dry run', async () => {
                const failure = await execAsync(
                    './bin.mjs --ci=false --dry-run --file-path ./dist-test/data/not-populated.js'
                );

                expect(failure.stdout).to.equal('');
                expect(failure.stderr).to.equal('');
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
