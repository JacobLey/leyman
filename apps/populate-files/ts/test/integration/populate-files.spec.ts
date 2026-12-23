import { execFile } from 'node:child_process';
import { readFile, stat, writeFile } from 'node:fs/promises';
import Path from 'node:path';
import { promisify } from 'node:util';
import { dir, file } from 'tmp-promise';
import { stringToUint8Array } from 'uint8array-extras';
import { expect } from '@leyman/expect';
import { beforeEach, suite } from 'mocha-chain';
import { populateFile, populateFiles, PopulateFilesCheckError } from 'populate-files';

const execFileAsync = promisify(execFile);

const prettyJson = (json: object) => `${JSON.stringify(json, null, 2)}\n`;

/**
 * Preloads a hook that hides Biome and Prettier from `format-file`.
 */
const withoutFormatters = import.meta.resolve('#test/data/without-formatters.js');

/**
 * Turns JSON formatting off in a directory, so JSON is written as it is serialized, whatever config the tests run under.
 *
 * @param directory - directory to configure
 */
const disableJsonFormatting = async (directory: string): Promise<void> => {
    await writeFile(
        Path.join(directory, 'biome.json'),
        JSON.stringify({ json: { formatter: { enabled: false } } })
    );
};

suite('Integration test', () => {
    const withTmpFiles = beforeEach(async () => {
        const [tmpDir, tmpJsonFile, tmpTxtFile] = await Promise.all([
            dir({
                prefix: 'populate-file-dir',
                unsafeCleanup: true,
            }),
            file({
                prefix: 'populate-file-json',
                postfix: '.json',
            }),
            file({
                prefix: 'populate-file-txt',
                postfix: '.txt',
            }),
        ]);

        return { tmpDir, tmpJsonFile, tmpTxtFile };
    });

    withTmpFiles.afterEach(async ctx => {
        await Promise.all([
            ctx.tmpDir.cleanup(),
            ctx.tmpJsonFile.cleanup(),
            ctx.tmpTxtFile.cleanup(),
        ]);
    });

    suite('populateFile', () => {
        withTmpFiles.test('Writes new file', async ctx => {
            const filePath = Path.join(ctx.tmpDir.path, 'new-file');
            const content = { foo: '<bar>' };
            await disableJsonFormatting(ctx.tmpDir.path);

            expect(
                await populateFile(
                    {
                        filePath,
                        content: Promise.resolve(content),
                    },
                    { check: false, cwd: ctx.tmpDir.path }
                )
            ).to.deep.equal({
                updated: true,
                reason: 'file-not-exist',
                filePath,
            });

            const data = await readFile(filePath, 'utf8');
            expect(data).to.equal(prettyJson(content));
        });

        withTmpFiles.test('Writes an object as 2-space JSON without a formatter', async ctx => {
            const filePath = Path.join(ctx.tmpDir.path, 'data.json');
            const populate = `
                const { populateFile } = await import(${JSON.stringify(import.meta.resolve('populate-files'))});
                await populateFile(
                    { filePath: ${JSON.stringify(filePath)}, content: { a: 1, b: [1, 2] } },
                    { check: false }
                );
            `;

            await execFileAsync(
                process.execPath,
                ['--import', withoutFormatters, '--input-type=module', '--eval', populate],
                { cwd: ctx.tmpDir.path }
            );

            expect(await readFile(filePath, 'utf8')).to.equal(
                '{\n  "a": 1,\n  "b": [\n    1,\n    2\n  ]\n}\n'
            );
        });

        withTmpFiles.test('Updates file out of sync, then skips future updates', async ctx => {
            const content = new Uint8Array([12, 34, 56, 78, 90]);

            expect(
                await populateFile(
                    {
                        filePath: ctx.tmpJsonFile.path,
                        content,
                    },
                    { check: false }
                )
            ).to.deep.equal({
                updated: true,
                reason: 'content-changed',
                filePath: ctx.tmpJsonFile.path,
            });

            const data = await readFile(ctx.tmpJsonFile.path);
            expect(new Uint8Array(data)).to.deep.equal(content);

            expect(
                await populateFile(
                    {
                        filePath: ctx.tmpJsonFile.path,
                        content,
                    },
                    { check: false }
                )
            ).to.deep.equal({
                updated: false,
                filePath: ctx.tmpJsonFile.path,
            });
        });

        withTmpFiles.test('Does not update file during dry run', async ctx => {
            const content = { getsWritten: false };

            expect(
                await populateFile(
                    {
                        filePath: ctx.tmpJsonFile.path,
                        content: Promise.resolve(stringToUint8Array(JSON.stringify(content))),
                    },
                    { check: false, dryRun: true }
                )
            ).to.deep.equal({
                updated: true,
                reason: 'content-changed',
                filePath: ctx.tmpJsonFile.path,
            });

            const data = await readFile(ctx.tmpJsonFile.path, 'utf8');
            expect(data).to.not.deep.equal(content);
        });

        withTmpFiles.test('Errors when file is changed during check', async ctx => {
            const content = { getsWritten: false, throwsError: true };

            const thrown: unknown = await expect(
                populateFile(
                    {
                        filePath: ctx.tmpJsonFile.path,
                        content,
                    },
                    { check: true, dryRun: true }
                )
            ).to.be.rejectedWith(PopulateFilesCheckError);
            expect(thrown)
                .to.have.property('message')
                .that.includes(
                    `File ${ctx.tmpJsonFile.path} not up to date. Reason: content-changed`
                );

            const data = await readFile(ctx.tmpJsonFile.path, 'utf8');
            expect(data).to.not.deep.equal(content);
        });

        withTmpFiles.test('Says where a changed file first differs during check', async ctx => {
            await writeFile(ctx.tmpTxtFile.path, 'same\nold\n');

            await expect(
                populateFile(
                    { filePath: ctx.tmpTxtFile.path, content: 'same\nnew\n' },
                    { check: true }
                )
            ).to.be.rejectedWith(
                PopulateFilesCheckError,
                `File ${ctx.tmpTxtFile.path} not up to date. Reason: content-changed (line 2: expected "new", found "old")`
            );
        });

        withTmpFiles.test('Errors when file is created during check', async ctx => {
            const content = 'File will not exist';
            const txtPath = Path.join(ctx.tmpDir.path, 'new-txt-file.txt');

            const thrown: unknown = await expect(
                populateFile(
                    {
                        filePath: txtPath,
                        content: Promise.resolve(content),
                    },
                    { check: true, dryRun: true }
                )
            ).to.be.rejectedWith(PopulateFilesCheckError);
            expect(thrown).to.include({
                name: 'PopulateFilesCheckError',
                message: `File ${txtPath} not up to date. Reason: file-not-exist`,
            });

            const readThrown: unknown = await expect(readFile(txtPath, 'utf8')).to.be.rejectedWith(
                Error
            );
            expect(readThrown)
                .to.have.property('message')
                .that.includes('ENOENT: no such file or director');
        });

        withTmpFiles.test('Compares text regardless of CRLF, and bytes exactly', async ctx => {
            const options = { cwd: ctx.tmpDir.path, dryRun: true, check: false };
            const isUpdated = async (
                content: object | string,
                existing: string
            ): Promise<boolean> => {
                await writeFile(ctx.tmpTxtFile.path, existing);
                const { updated } = await populateFile(
                    { filePath: ctx.tmpTxtFile.path, content },
                    options
                );
                return updated;
            };

            expect(await isUpdated('a\nb\n', 'a\r\nb\n')).to.equal(false);
            await disableJsonFormatting(ctx.tmpDir.path);
            expect(await isUpdated({ a: 1 }, '{\r\n  "a": 1\r\n}\r\n')).to.equal(false);
            expect(await isUpdated(stringToUint8Array('a\n'), 'a\r\n')).to.equal(true);
            expect(await isUpdated(stringToUint8Array('a\n'), 'a\n')).to.equal(false);
        });

        withTmpFiles.test('Propagates errors reading the existing file', async ctx => {
            // A directory can't be read as a file, so it is not reported as missing
            await expect(
                populateFile({ filePath: ctx.tmpDir.path, content: 'text' }, { check: true })
            ).to.be.rejectedWith(Error, 'EISDIR');
        });
    });

    suite('populateFiles', () => {
        withTmpFiles.test('Writes new files', async ctx => {
            const jsonFilePath = Path.join(ctx.tmpDir.path, 'new-json-file');
            const txtFilePath = Path.join(ctx.tmpDir.path, 'new-txt-file');
            const content = { foo: '<bar>' };
            await disableJsonFormatting(ctx.tmpDir.path);

            expect(
                await populateFiles(
                    [
                        {
                            filePath: jsonFilePath,
                            content: Promise.resolve(content),
                        },
                        {
                            filePath: txtFilePath,
                            content: Promise.resolve(content.foo),
                        },
                    ],
                    { check: false, cwd: ctx.tmpDir.path }
                )
            ).to.deep.equal([
                {
                    updated: true,
                    reason: 'file-not-exist',
                    filePath: jsonFilePath,
                },
                {
                    updated: true,
                    reason: 'file-not-exist',
                    filePath: txtFilePath,
                },
            ]);

            const [jsonData, txtData] = await Promise.all([
                readFile(jsonFilePath, 'utf8'),
                readFile(txtFilePath, 'utf8'),
            ]);
            expect(jsonData).to.equal(prettyJson(content));
            expect(txtData).to.equal(content.foo);

            expect(
                await populateFiles(
                    [
                        {
                            filePath: jsonFilePath,
                            content,
                        },
                        {
                            filePath: txtFilePath,
                            content: content.foo,
                        },
                    ],
                    { check: false, cwd: ctx.tmpDir.path }
                )
            ).to.deep.equal([
                {
                    updated: false,
                    filePath: jsonFilePath,
                },
                {
                    updated: false,
                    filePath: txtFilePath,
                },
            ]);
        });

        withTmpFiles.test('Updates file out of sync', async ctx => {
            const jsonContent = { fiddle: ['dee', 'dum'] };
            const rawData = new Uint8Array([12, 3, 45, 6, 78, 9]);

            expect(
                await populateFiles(
                    [
                        {
                            filePath: ctx.tmpJsonFile.path,
                            content: JSON.stringify(jsonContent, null, 4),
                        },
                        {
                            filePath: ctx.tmpTxtFile.path,
                            content: rawData,
                        },
                    ],
                    { check: false }
                )
            ).to.deep.equal([
                {
                    updated: true,
                    reason: 'content-changed',
                    filePath: ctx.tmpJsonFile.path,
                },
                {
                    updated: true,
                    reason: 'content-changed',
                    filePath: ctx.tmpTxtFile.path,
                },
            ]);

            const [jsonData, txtData] = await Promise.all([
                readFile(ctx.tmpJsonFile.path, 'utf8'),
                readFile(ctx.tmpTxtFile.path),
            ]);
            expect(jsonData).to.equal(JSON.stringify(jsonContent, null, 4));
            expect(new Uint8Array(txtData)).to.deep.equal(rawData);
        });

        withTmpFiles.test('Does not update file during dry run', async ctx => {
            const jsonContent = { getsWritten: false };
            const txtContent = 'abc123\n';

            expect(
                await populateFiles(
                    [
                        {
                            filePath: ctx.tmpJsonFile.path,
                            content: JSON.stringify(jsonContent),
                        },
                        {
                            filePath: ctx.tmpTxtFile.path,
                            content: Promise.resolve(stringToUint8Array(txtContent)),
                        },
                    ],
                    { check: false, dryRun: true }
                )
            ).to.deep.equal([
                {
                    updated: true,
                    reason: 'content-changed',
                    filePath: ctx.tmpJsonFile.path,
                },
                {
                    updated: true,
                    reason: 'content-changed',
                    filePath: ctx.tmpTxtFile.path,
                },
            ]);

            const [jsonData, txtData] = await Promise.all([
                readFile(ctx.tmpJsonFile.path, 'utf8'),
                readFile(ctx.tmpTxtFile.path, 'utf8'),
            ]);
            expect(jsonData).to.not.equal(JSON.stringify(jsonContent));
            expect(txtData).to.not.equal(txtContent);
        });

        withTmpFiles.test('Errors when file is changed during check', async ctx => {
            const jsonContent = { getsWritten: false, throwsError: true };
            const txtContent = '\nout of sync!\n';

            const txtPath = Path.join(ctx.tmpDir.path, 'new-txt-file.txt');

            const thrown: unknown = await expect(
                populateFiles(
                    [
                        {
                            filePath: ctx.tmpJsonFile.path,
                            content: jsonContent,
                        },
                        {
                            filePath: txtPath,
                            content: Promise.resolve(txtContent),
                        },
                    ],
                    { check: true, dryRun: true }
                )
            ).to.be.rejectedWith(PopulateFilesCheckError);
            expect(thrown)
                .to.have.property('message')
                .that.includes(
                    [
                        `File ${ctx.tmpJsonFile.path} not up to date. Reason: content-changed (line 1: expected "{", found "")`,
                        `File ${txtPath} not up to date. Reason: file-not-exist`,
                    ].join(', ')
                );
            expect(thrown)
                .to.have.property('files')
                .that.deep.equals([
                    {
                        filePath: ctx.tmpJsonFile.path,
                        reason: 'content-changed',
                        difference: 'line 1: expected "{", found ""',
                    },
                    { filePath: txtPath, reason: 'file-not-exist' },
                ]);

            const jsonData = await readFile(ctx.tmpJsonFile.path, 'utf8');
            expect(jsonData).to.not.equal(prettyJson(jsonContent));

            const readThrown: unknown = await expect(readFile(txtPath, 'utf8')).to.be.rejectedWith(
                Error
            );
            expect(readThrown)
                .to.have.property('message')
                .that.includes('ENOENT: no such file or director');
        });

        withTmpFiles.test('Rejects the same file twice', async ctx => {
            await expect(
                populateFiles(
                    [
                        { filePath: 'a.txt', content: 'a' },
                        { filePath: './a.txt', content: 'b' },
                    ],
                    { cwd: ctx.tmpDir.path, check: false }
                )
            ).to.be.rejectedWith(
                TypeError,
                `File is populated more than once: ${Path.join(ctx.tmpDir.path, 'a.txt')}`
            );
        });

        withTmpFiles.test('--clean without a manifest fails', async ctx => {
            const stalePath = Path.join(ctx.tmpDir.path, 'stale.txt');
            await writeFile(stalePath, 'I am stale');

            await expect(
                populateFiles([], { check: false, clean: true, targetDir: ctx.tmpDir.path })
            ).to.be.rejectedWith(
                TypeError,
                '`clean` needs a `manifest`, to only remove the files it lists. Pass `unsafeCleanUnlisted: true` to remove every file in `targetDir` that is not written instead'
            );
            expect(await readFile(stalePath, 'utf8')).to.equal('I am stale');
        });

        withTmpFiles.test('unsafeCleanUnlisted without --clean fails', async ctx => {
            await expect(
                populateFiles([], {
                    check: false,
                    unsafeCleanUnlisted: true,
                    targetDir: ctx.tmpDir.path,
                })
            ).to.be.rejectedWith(
                TypeError,
                '`unsafeCleanUnlisted` only applies with `clean: true`'
            );
        });

        withTmpFiles.test('unsafeCleanUnlisted with a manifest fails', async ctx => {
            await expect(
                populateFiles([], {
                    check: false,
                    clean: true,
                    unsafeCleanUnlisted: true,
                    manifest: 'manifest.json',
                    cwd: ctx.tmpDir.path,
                })
            ).to.be.rejectedWith(
                TypeError,
                '`unsafeCleanUnlisted` does not apply with a `manifest`, which limits `clean` to the files it lists'
            );
        });

        withTmpFiles.test('unsafeCleanUnlisted deletes stale files', async ctx => {
            const generatedPath = Path.join(ctx.tmpDir.path, 'generated.txt');
            const stalePath = Path.join(ctx.tmpDir.path, 'stale.txt');

            await writeFile(stalePath, 'I am stale');

            const results = await populateFiles([{ filePath: generatedPath, content: 'hello' }], {
                check: false,
                clean: true,
                unsafeCleanUnlisted: true,
                targetDir: ctx.tmpDir.path,
            });

            expect(results).to.deep.equal([
                { updated: true, reason: 'file-not-exist', filePath: generatedPath },
                { updated: true, reason: 'stale-file', filePath: stalePath },
            ]);

            expect(await readFile(generatedPath, 'utf8')).to.equal('hello');
            const thrown: unknown = await expect(stat(stalePath)).to.be.rejectedWith(Error);
            expect(thrown).to.have.property('message').that.includes('ENOENT');
        });

        withTmpFiles.test(
            'unsafeCleanUnlisted with --dry-run does not delete stale files',
            async ctx => {
                const generatedPath = Path.join(ctx.tmpDir.path, 'generated.txt');
                const stalePath = Path.join(ctx.tmpDir.path, 'stale.txt');

                await writeFile(stalePath, 'I am stale');

                const results = await populateFiles(
                    [{ filePath: generatedPath, content: 'hello' }],
                    {
                        check: false,
                        dryRun: true,
                        clean: true,
                        unsafeCleanUnlisted: true,
                        targetDir: ctx.tmpDir.path,
                    }
                );

                expect(results).to.deep.equal([
                    { updated: true, reason: 'file-not-exist', filePath: generatedPath },
                    { updated: true, reason: 'stale-file', filePath: stalePath },
                ]);

                expect(await readFile(stalePath, 'utf8')).to.equal('I am stale');
            }
        );

        withTmpFiles.test(
            'unsafeCleanUnlisted with --ci fails when stale files exist',
            async ctx => {
                const generatedPath = Path.join(ctx.tmpDir.path, 'generated.txt');
                const stalePath = Path.join(ctx.tmpDir.path, 'stale.txt');
                const content = 'hello';

                await Promise.all([
                    writeFile(stalePath, 'I am stale'),
                    writeFile(generatedPath, content),
                ]);

                const thrown: unknown = await expect(
                    populateFiles([{ filePath: generatedPath, content }], {
                        check: true,
                        clean: true,
                        unsafeCleanUnlisted: true,
                        targetDir: ctx.tmpDir.path,
                    })
                ).to.be.rejectedWith(PopulateFilesCheckError);
                expect(thrown)
                    .to.have.property('message')
                    .that.includes(`File ${stalePath} not up to date. Reason: stale-file`);

                expect(await readFile(stalePath, 'utf8')).to.equal('I am stale');
            }
        );

        withTmpFiles.test('unsafeCleanUnlisted with no stale files passes cleanly', async ctx => {
            const generatedPath = Path.join(ctx.tmpDir.path, 'generated.txt');
            const content = 'hello';

            await writeFile(generatedPath, content);

            const results = await populateFiles([{ filePath: generatedPath, content }], {
                check: true,
                clean: true,
                unsafeCleanUnlisted: true,
                targetDir: ctx.tmpDir.path,
            });

            expect(results).to.deep.equal([{ updated: false, filePath: generatedPath }]);
        });

        withTmpFiles.test(
            'unsafeCleanUnlisted with 0 inputs to non-existent directory succeeds',
            async ctx => {
                const nonExistentDir = Path.join(ctx.tmpDir.path, 'does-not-exist');

                const results = await populateFiles([], {
                    check: false,
                    clean: true,
                    unsafeCleanUnlisted: true,
                    targetDir: nonExistentDir,
                });

                expect(results).to.deep.equal([]);
            }
        );

        withTmpFiles.test('unsafeCleanUnlisted propagates unknown readdir errors', async ctx => {
            const thrown: unknown = await expect(
                populateFiles([], {
                    check: false,
                    clean: true,
                    unsafeCleanUnlisted: true,
                    targetDir: ctx.tmpTxtFile.path,
                })
            ).to.be.rejectedWith(Error);
            expect(thrown).to.have.property('message').that.includes('ENOTDIR');
        });
    });
});
