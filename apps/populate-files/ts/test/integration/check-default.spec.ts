import { execFile } from 'node:child_process';
import { readFile, writeFile } from 'node:fs/promises';
import Path from 'node:path';
import { promisify } from 'node:util';
import { dir } from 'tmp-promise';
import { expect } from '@leyman/expect';
import { beforeEach, suite, test } from 'mocha-chain';
import { populateFile, populateFiles, PopulateFilesCheckError } from 'populate-files';

const execFileAsync = promisify(execFile);

// eslint-disable-next-line n/no-process-env -- What a child process needs to run, and to record its coverage
const { NODE_V8_COVERAGE, PATH } = process.env;
/**
 * An environment with none of the variables that say it is CI, whatever this test runs in.
 */
const withoutCi = { NODE_V8_COVERAGE, PATH };
const inCi = { ...withoutCi, CI: 'true' };

const file = { filePath: 'a.txt', content: 'new' };
/**
 * A file that no test writes.
 */
const missing = { filePath: Path.join(import.meta.dirname, 'missing.txt'), content: 'new' };

/**
 * The calls to try, as source for a process of its own: whether it is CI is read once, on import.
 */
const calls = {
    populateFile: `populateFile(${JSON.stringify(file)}, options)`,
    populateFiles: `populateFiles([${JSON.stringify(file)}], options)`,
};

suite('Whether to check', () => {
    const withStaleFile = beforeEach(async () => {
        const { path: cwd, cleanup } = await dir({
            prefix: 'populate-files-check',
            unsafeCleanup: true,
        });
        await writeFile(Path.join(cwd, file.filePath), 'old');
        return {
            cleanup,
            contents: async () => readFile(Path.join(cwd, file.filePath), 'utf8'),
            run: async (
                call: string,
                env: Readonly<Record<string, string | undefined>>,
                options: object
            ) =>
                execFileAsync(
                    process.execPath,
                    [
                        '--input-type=module',
                        '--eval',
                        `import { populateFile, populateFiles } from 'populate-files';
                        const options = ${JSON.stringify({ ...options, cwd })};
                        await ${call};`,
                    ],
                    { cwd: import.meta.dirname, env }
                ),
        };
    });
    withStaleFile.afterEach(async ({ cleanup }) => {
        await cleanup();
    });

    for (const [name, call] of Object.entries(calls)) {
        suite(name, () => {
            for (const [where, env] of [
                ['in CI', inCi],
                ['outside of CI', withoutCi],
            ] as const) {
                withStaleFile.test(
                    `Checks by default ${where}, and says how to write`,
                    async ({ contents, run }) => {
                        await expect(run(call, env, {})).to.be.rejectedWith(
                            /PopulateFilesCheckError: File [^\n]+ not up to date\. Reason: content-changed [^\n]+\. Pass `check: false` to write the changes\.\n/v
                        );

                        expect(await contents()).to.equal('old');
                    }
                );

                withStaleFile.test(
                    `Writes with check: false ${where}`,
                    async ({ contents, run }) => {
                        await run(call, env, { check: false });

                        expect(await contents()).to.equal('new');
                    }
                );
            }

            withStaleFile.test('Checks in CI with unsafeCheckInCi', async ({ contents, run }) => {
                await expect(run(call, inCi, { unsafeCheckInCi: true })).to.be.rejectedWith(
                    'PopulateFilesCheckError'
                );

                expect(await contents()).to.equal('old');
            });

            withStaleFile.test(
                'Writes outside of CI with unsafeCheckInCi',
                async ({ contents, run }) => {
                    await run(call, withoutCi, { unsafeCheckInCi: true });

                    expect(await contents()).to.equal('new');
                }
            );
        });
    }

    for (const check of [undefined, null]) {
        test(`Checks when check is ${String(check)}`, async () => {
            await expect(populateFile(missing, { check })).to.be.rejectedWith(
                PopulateFilesCheckError
            );
        });

        test(`Accepts unsafeCheckInCi when check is ${String(check)}`, async () => {
            const options = { check, unsafeCheckInCi: true, dryRun: true, cwd: '/' };

            expect(await populateFiles([], options)).to.deep.equal([]);
        });
    }

    test('Says nothing of writing when the check was asked for', async () => {
        await expect(populateFile(missing, { check: true }))
            .to.be.rejectedWith(PopulateFilesCheckError)
            .and.eventually.have.property('message')
            .that.matches(/Reason: file-not-exist$/v);
    });

    test('Previews a dry run, without failing', async () => {
        const updated = { filePath: missing.filePath, updated: true, reason: 'file-not-exist' };

        expect(await populateFile(missing, { dryRun: true })).to.deep.equal(updated);
        expect(await populateFiles([missing], { dryRun: true })).to.deep.equal([updated]);
    });

    test('Fails a dry run that is asked to check', async () => {
        await expect(populateFile(missing, { dryRun: true, check: true })).to.be.rejectedWith(
            PopulateFilesCheckError
        );
    });

    for (const options of [
        { check: true, unsafeCheckInCi: true },
        { check: false, unsafeCheckInCi: true },
    ]) {
        test(`Refuses ${JSON.stringify(options)}`, async () => {
            const message = '`unsafeCheckInCi` does not apply with `check`';

            await expect(populateFile(missing, options)).to.be.rejectedWith(TypeError, message);
            await expect(populateFiles([missing], options)).to.be.rejectedWith(TypeError, message);
        });
    }
});
