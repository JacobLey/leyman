import { writeFile } from 'node:fs/promises';
import Path from 'node:path';
import { dir } from 'tmp-promise';
import { stringToUint8Array, uint8ArrayToString } from 'uint8array-extras';
import { expect } from '@leyman/expect';
import { suite, test } from 'mocha-chain';
import { normalizeFileParams, normalizeFilesParams } from '#internal/lib/normalize.js';

const cwd = import.meta.dirname;

suite('normalize', () => {
    suite('normalizeFileParams', () => {
        test('success', async () => {
            expect(
                await normalizeFileParams(
                    {
                        filePath: 'file/path',
                        content: '<content>',
                    },
                    {
                        dryRun: true,
                        check: false,
                        cwd,
                    }
                )
            ).to.deep.equal({
                filePath: Path.join(cwd, 'file/path'),
                content: stringToUint8Array('<content>'),
                isLfText: true,
                signed: false,
                dryRun: true,
                check: false,
                isDefaultCheck: false,
                force: false,
                manifestPath: null,
                cwd,
            });
        });

        test('Formats an object with the config found from cwd', async () => {
            const tmpDir = await dir({ unsafeCleanup: true });
            try {
                await writeFile(
                    Path.join(tmpDir.path, 'biome.json'),
                    JSON.stringify({
                        formatter: { indentStyle: 'space', indentWidth: 4 },
                        json: { formatter: { lineWidth: 1 } },
                    })
                );

                const { content } = await normalizeFileParams(
                    { filePath: 'file.json', content: { foo: 'bar' } },
                    { cwd: tmpDir.path }
                );

                expect(content).to.deep.equal(stringToUint8Array('{\n    "foo": "bar"\n}\n'));
            } finally {
                await tmpDir.cleanup();
            }
        });

        test('Formats a package.json as Biome does, and other names as JSON', async () => {
            const tmpDir = await dir({ unsafeCleanup: true });
            const contentOf = async (filePath: string): Promise<string> => {
                const { content } = await normalizeFileParams(
                    { filePath, content: { files: ['dist'] } },
                    { cwd: tmpDir.path }
                );
                return uint8ArrayToString(content as Uint8Array);
            };
            try {
                await writeFile(Path.join(tmpDir.path, 'biome.json'), '{}');

                // Biome writes every array of a package.json on several lines
                expect(await contentOf('nested/package.json')).to.equal(
                    '{\n\t"files": [\n\t\t"dist"\n\t]\n}\n'
                );
                expect(await contentOf('other.json')).to.equal('{\n\t"files": ["dist"]\n}\n');
                expect(await contentOf('.configrc')).to.equal('{\n\t"files": ["dist"]\n}\n');
            } finally {
                await tmpDir.cleanup();
            }
        });

        test('Options are optional', async () => {
            expect(
                await normalizeFileParams({
                    filePath: '/file/path',
                    // Formatted the same by any config
                    content: Promise.resolve({}),
                })
            ).to.deep.equal({
                filePath: '/file/path',
                content: stringToUint8Array('{}\n'),
                isLfText: true,
                signed: false,
                dryRun: false,
                check: true,
                isDefaultCheck: true,
                force: false,
                manifestPath: null,
                cwd: process.cwd(),
            });
        });
    });

    suite('normalizeFilesParams', () => {
        test('success', async () => {
            expect(
                await normalizeFilesParams(
                    [
                        {
                            filePath: 'file/path/1',
                            content: '<content>',
                        },
                        {
                            filePath: '/file/path/2',
                            content: new Uint8Array([1, 2, 3, 4]),
                        },
                    ],
                    {
                        dryRun: true,
                        check: false,
                        clean: true,
                        unsafeCleanUnlisted: true,
                        targetDir: 'target',
                        cwd,
                    }
                )
            ).to.deep.equal({
                files: [
                    {
                        filePath: Path.join(cwd, 'target/file/path/1'),
                        content: stringToUint8Array('<content>'),
                        isLfText: true,
                        signed: false,
                    },
                    {
                        filePath: '/file/path/2',
                        content: new Uint8Array([1, 2, 3, 4]),
                        isLfText: false,
                        signed: false,
                    },
                ],
                targetDir: Path.join(cwd, 'target'),
                check: false,
                isDefaultCheck: false,
                dryRun: true,
                clean: true,
                force: false,
                manifestPath: null,
                cwd,
            });
        });

        test('Options are optional', async () => {
            expect(
                await normalizeFilesParams([
                    // Formatted the same by any config
                    { filePath: 'file/path/1', content: {} },
                    { filePath: '/file/path/2', content: Promise.resolve('<data>') },
                ])
            ).to.deep.equal({
                files: [
                    {
                        filePath: Path.resolve('file/path/1'),
                        content: stringToUint8Array('{}\n'),
                        isLfText: true,
                        signed: false,
                    },
                    {
                        filePath: '/file/path/2',
                        content: stringToUint8Array('<data>'),
                        isLfText: true,
                        signed: false,
                    },
                ],
                targetDir: Path.resolve(),
                check: true,
                isDefaultCheck: true,
                dryRun: false,
                clean: false,
                force: false,
                manifestPath: null,
                cwd: process.cwd(),
            });
        });

        test('clean with a manifest of null', async () => {
            await expect(normalizeFilesParams([], { clean: true, manifest: null }))
                .to.be.rejectedWith(TypeError)
                .and.eventually.have.property('message')
                .that.matches(/^`clean` needs a `manifest`/v);
        });
    });
});
