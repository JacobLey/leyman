import { access, mkdir, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import Path from 'node:path';
import { dir } from 'tmp-promise';
import { expect } from '@leyman/expect';
import { contentHash, GeneratedSignatureManifestError, parseManifest } from 'generated-signature';
import { beforeEach, suite } from 'mocha-chain';
import { populateFile, populateFiles, PopulateFilesOwnershipError } from 'populate-files';

const isFile = async (filePath: string): Promise<boolean> => {
    try {
        await access(filePath);
        return true;
    } catch {
        return false;
    }
};

suite('Manifest', () => {
    const withDir = beforeEach(async () => {
        const tmpDir = await dir({ prefix: 'populate-files-manifest', unsafeCleanup: true });
        const resolve = (path: string): string => Path.join(tmpDir.path, path);
        const options = {
            check: false,
            cwd: tmpDir.path,
            targetDir: 'out',
            manifest: 'manifest.json',
        } as const;
        const readManifest = async () =>
            parseManifest(await readFile(resolve('manifest.json'), 'utf8')).files;
        return { tmpDir, resolve, options, readManifest };
    });

    withDir.afterEach(async ctx => {
        await ctx.tmpDir.cleanup();
    });

    const files = [
        { filePath: 'a.json', content: { a: 1 } },
        { filePath: 'b.ts', content: 'export const b = 1;\n', signed: true },
    ] as const;

    withDir.test('Lists every file, relative to the manifest', async ctx => {
        await populateFiles([...files], ctx.options);

        expect(await ctx.readManifest()).to.deep.equal({
            'out/a.json': { hash: contentHash(await readFile(ctx.resolve('out/a.json'))) },
            'out/b.ts': { signature: 'inline' },
        });
    });

    withDir.test('Records inputs', async ctx => {
        await populateFiles(
            [{ filePath: 'a.json', content: {}, manifestInputs: { generator: 'x@1' } }],
            ctx.options
        );

        expect(await ctx.readManifest()).to.have.deep.nested.property(
            String.raw`out/a\.json.inputs`,
            {
                generator: 'x@1',
            }
        );
    });

    withDir.test('Refuses inputs without a manifest', async ctx => {
        const file = { filePath: 'a.json', content: {}, manifestInputs: { generator: 'x@1' } };
        const options = { ...ctx.options, manifest: null };
        const message = `\`manifestInputs\` of ${ctx.resolve('out/a.json')} are recorded in the \`manifest\`, and there is none. Pass \`manifest\`, or leave them out`;

        await expect(populateFiles([files[1], file], options)).to.be.rejectedWith(
            TypeError,
            message
        );
        await expect(populateFile(file, options)).to.be.rejectedWith(TypeError, message);
        await expect(readFile(ctx.resolve('out/a.json'))).to.be.rejectedWith('ENOENT');
    });

    withDir.test('Reports the manifest as written', async ctx => {
        const results = await populateFiles([...files], ctx.options);

        expect(results.map(result => result.filePath)).to.include(ctx.resolve('manifest.json'));
    });

    withDir.test('Nothing changes on a second run', async ctx => {
        await populateFiles([...files], ctx.options);

        const results = await populateFiles([...files], { ...ctx.options, check: true });

        expect(results.every(result => !result.updated)).to.equal(true);
    });

    withDir.test('Check fails when only the manifest would change', async ctx => {
        await populateFiles([...files], ctx.options);

        await expect(
            populateFiles([{ ...files[0], manifestInputs: { generator: 'x@2' } }, files[1]], {
                ...ctx.options,
                check: true,
            })
        ).to.be.rejectedWith(Error, 'manifest.json');
    });

    withDir.test('Dry run does not write the manifest', async ctx => {
        await populateFiles([...files], { ...ctx.options, dryRun: true });

        expect(await isFile(ctx.resolve('manifest.json'))).to.equal(false);
    });

    withDir.test('Is formatted with the config found from cwd', async ctx => {
        await writeFile(
            ctx.resolve('biome.json'),
            JSON.stringify({
                formatter: { indentStyle: 'space', indentWidth: 4 },
                json: { formatter: { lineWidth: 1 } },
            })
        );

        await populateFiles([files[1]], ctx.options);

        expect(await readFile(ctx.resolve('manifest.json'), 'utf8')).to.equal(
            [
                '{',
                '    "version": 1,',
                '    "files": {',
                '        "out/b.ts": {',
                '            "signature": "inline"',
                '        }',
                '    }',
                '}',
                '',
            ].join('\n')
        );
    });

    withDir.test('Rejects an invalid manifest', async ctx => {
        await writeFile(ctx.resolve('manifest.json'), '{}');

        await expect(populateFiles([...files], ctx.options)).to.be.rejectedWith(
            GeneratedSignatureManifestError
        );
    });

    withDir.test('Names both paths of a file listed twice', async ctx => {
        const entry = { hash: contentHash('') };
        await writeFile(
            ctx.resolve('manifest.json'),
            JSON.stringify({ version: 1, files: { 'out/a.json': entry, './out/a.json': entry } })
        );

        await expect(populateFiles([...files], ctx.options)).to.be.rejectedWith(
            GeneratedSignatureManifestError,
            `${ctx.resolve('manifest.json')} lists ./out/a.json and out/a.json, which are the same file`
        );
    });

    suite('Ownership', () => {
        withDir.test('Refuses to overwrite an edited file', async ctx => {
            await populateFiles([...files], ctx.options);
            await writeFile(ctx.resolve('out/a.json'), '{"edited": true}\n');

            await expect(populateFiles([...files], ctx.options))
                .to.be.rejectedWith(PopulateFilesOwnershipError)
                .and.eventually.include({
                    name: 'PopulateFilesOwnershipError',
                    reason: 'edited',
                    message: `File ${ctx.resolve('out/a.json')} was edited since it was generated. Pass \`force\` to overwrite it.`,
                });
        });

        withDir.test('Refuses to overwrite a file it did not write', async ctx => {
            await populateFiles([files[1]], ctx.options);
            await writeFile(ctx.resolve('out/a.json'), '{"handwritten": true}\n');

            await expect(populateFiles([...files], ctx.options))
                .to.be.rejectedWith(PopulateFilesOwnershipError)
                .and.eventually.include({
                    reason: 'not-owned',
                    message: `File ${ctx.resolve('out/a.json')} exists but is not marked as generated (not listed in the manifest). Pass \`force\` to overwrite it.`,
                });
        });

        withDir.test('Adopts an unlisted file that is already up to date', async ctx => {
            await populateFiles([...files], { ...ctx.options, manifest: null });

            await populateFiles([...files], ctx.options);

            expect(await ctx.readManifest()).to.have.property('out/a.json');
        });

        withDir.test('Overwrites an edited file with force', async ctx => {
            await populateFiles([...files], ctx.options);
            await writeFile(ctx.resolve('out/a.json'), '{"edited": true}\n');

            await populateFiles([...files], { ...ctx.options, force: true });

            expect(JSON.parse(await readFile(ctx.resolve('out/a.json'), 'utf8'))).to.deep.equal({
                a: 1,
            });
        });
    });

    suite('clean', () => {
        const cleanOptions = (ctx: { options: object }) => ({ ...ctx.options, clean: true });

        withDir.test('Removes files the manifest lists that are no longer written', async ctx => {
            await populateFiles([...files], ctx.options);

            await populateFiles([files[1]], cleanOptions(ctx));

            expect(await isFile(ctx.resolve('out/a.json'))).to.equal(false);
            expect(await ctx.readManifest()).to.not.have.property('out/a.json');
        });

        withDir.test('Removes stale files in order of their full paths', async ctx => {
            // Listed as ../out/a.txt and b.txt, the other way around
            const options = { ...ctx.options, manifest: 'meta/manifest.json' };
            await populateFiles(
                [
                    { filePath: 'a.txt', content: 'a' },
                    { filePath: '../meta/b.txt', content: 'b' },
                ],
                options
            );

            const results = await populateFiles([], { ...options, clean: true });

            expect(
                results.filter(result => result.updated).map(result => result.filePath)
            ).to.deep.equal([
                ctx.resolve('meta/manifest.json'),
                ctx.resolve('meta/b.txt'),
                ctx.resolve('out/a.txt'),
            ]);
        });

        withDir.test('Refuses to remove a listed file outside, naming its entry', async ctx => {
            const options = { ...cleanOptions(ctx), cwd: ctx.resolve('project') };
            await mkdir(ctx.resolve('project'));
            await writeFile(ctx.resolve('outside.txt'), 'mine\n');
            const entry = { hash: contentHash('mine\n') };

            for (const listed of ['../outside.txt', ctx.resolve('outside.txt')]) {
                await writeFile(
                    ctx.resolve('project/manifest.json'),
                    JSON.stringify({ version: 1, files: { [listed]: entry } })
                );

                await expect(
                    populateFiles([...files], { ...options, force: true })
                ).to.be.rejectedWith(
                    GeneratedSignatureManifestError,
                    `${ctx.resolve('project/manifest.json')} lists ${listed}, which \`clean\` would remove, though it is outside of both the manifest's directory and \`targetDir\`. Remove the entry, and the file too if it was generated`
                );
            }

            expect(await isFile(ctx.resolve('outside.txt'))).to.equal(true);
            expect(await isFile(ctx.resolve('project/out/a.json'))).to.equal(false);
        });

        withDir.test('Refuses to remove a listed file that a link leads out to', async ctx => {
            await mkdir(ctx.resolve('project'));
            await mkdir(ctx.resolve('outside'));
            await writeFile(ctx.resolve('outside/a.txt'), 'mine\n');
            await symlink(ctx.resolve('outside'), ctx.resolve('project/link'));
            await writeFile(
                ctx.resolve('project/manifest.json'),
                JSON.stringify({
                    version: 1,
                    files: { 'link/a.txt': { hash: contentHash('mine\n') } },
                })
            );

            await expect(
                populateFiles([...files], {
                    ...cleanOptions(ctx),
                    cwd: ctx.resolve('project'),
                    force: true,
                })
            ).to.be.rejectedWith(GeneratedSignatureManifestError, 'lists link/a.txt, which');

            expect(await isFile(ctx.resolve('outside/a.txt'))).to.equal(true);
        });

        withDir.test('Removes listed files through links that stay inside', async ctx => {
            // The target directory is itself a link, and so is a directory in it
            await mkdir(ctx.resolve('real/sub'), { recursive: true });
            await symlink(ctx.resolve('real'), ctx.resolve('out'));
            await symlink(ctx.resolve('real/sub'), ctx.resolve('real/link'));
            const file = { filePath: 'link/a.txt', content: 'a\n' };
            await populateFiles([file], ctx.options);

            await populateFiles([], cleanOptions(ctx));

            expect(await isFile(ctx.resolve('real/sub/a.txt'))).to.equal(false);
        });

        withDir.test('Fails when a directory cannot be resolved', async ctx => {
            await populateFiles([{ filePath: 'a.txt', content: 'a\n' }], ctx.options);
            await rm(ctx.resolve('out'), { recursive: true });
            await symlink(ctx.resolve('out'), ctx.resolve('out'));

            await expect(populateFiles([], cleanOptions(ctx)))
                .to.be.rejectedWith(Error)
                .and.eventually.have.property('code', 'ELOOP');
        });

        withDir.test('Ignores a listed file whose directory is gone', async ctx => {
            await populateFiles([{ filePath: 'deep/a.txt', content: 'a\n' }], ctx.options);
            await rm(ctx.resolve('out'), { recursive: true });

            await populateFiles([], cleanOptions(ctx));

            expect(await ctx.readManifest()).to.deep.equal({});
        });

        withDir.test('Keeps files the manifest does not list', async ctx => {
            await populateFiles([...files], ctx.options);
            await writeFile(ctx.resolve('out/other.txt'), 'mine');

            await populateFiles([...files], cleanOptions(ctx));

            expect(await isFile(ctx.resolve('out/other.txt'))).to.equal(true);
        });

        withDir.test('Keeps a manifest inside the target directory', async ctx => {
            const options = { ...cleanOptions(ctx), manifest: 'out/manifest.json' };
            await populateFiles([...files], options);

            await populateFiles([...files], options);

            expect(await isFile(ctx.resolve('out/manifest.json'))).to.equal(true);
        });

        withDir.test('Ignores listed files that are already gone', async ctx => {
            await populateFiles([...files], ctx.options);
            await rm(ctx.resolve('out/a.json'));

            const results = await populateFiles([files[1]], cleanOptions(ctx));

            expect(results.map(result => result.filePath)).to.not.include(
                ctx.resolve('out/a.json')
            );
        });

        withDir.test('Refuses to remove an edited file', async ctx => {
            await populateFiles([...files], ctx.options);
            await writeFile(ctx.resolve('out/a.json'), '{"edited": true}\n');

            await expect(populateFiles([files[1]], cleanOptions(ctx)))
                .to.be.rejectedWith(PopulateFilesOwnershipError)
                .and.eventually.include({
                    name: 'PopulateFilesOwnershipError',
                    reason: 'edited',
                    message: `File ${ctx.resolve('out/a.json')} was edited since it was generated. Pass \`force\` to overwrite it.`,
                });
        });

        withDir.test('Removes an edited file with force', async ctx => {
            await populateFiles([...files], ctx.options);
            await writeFile(ctx.resolve('out/a.json'), '{"edited": true}\n');

            await populateFiles([files[1]], { ...cleanOptions(ctx), force: true });

            expect(await isFile(ctx.resolve('out/a.json'))).to.equal(false);
        });

        withDir.test('Check fails on a stale file', async ctx => {
            await populateFiles([...files], ctx.options);

            await expect(
                populateFiles([files[1]], { ...cleanOptions(ctx), check: true })
            ).to.be.rejectedWith(Error, 'stale-file');
        });
    });

    suite('populateFile', () => {
        withDir.test('Keeps the entries of other files', async ctx => {
            await populateFile(files[0], ctx.options);
            await populateFile(files[1], ctx.options);

            expect(Object.keys(await ctx.readManifest())).to.deep.equal(['out/a.json', 'out/b.ts']);
        });

        withDir.test('Checks ownership', async ctx => {
            await populateFile(files[0], ctx.options);
            await writeFile(ctx.resolve('out/a.json'), '{"edited": true}\n');

            await expect(populateFile(files[0], ctx.options)).to.be.rejectedWith(
                PopulateFilesOwnershipError
            );
        });

        for (const option of ['clean', 'unsafeCleanUnlisted'] as const) {
            withDir.test(`Refuses ${option}`, async ctx => {
                await expect(
                    populateFile(files[0], { ...ctx.options, [option]: true })
                ).to.be.rejectedWith(TypeError, `\`${option}\` is only for \`populateFiles\``);
            });
        }

        withDir.test('Check names only the file when the manifest would change too', async ctx => {
            await populateFile(files[0], ctx.options);

            await expect(
                populateFile(
                    { filePath: 'a.json', content: { a: 2 } },
                    { ...ctx.options, check: true }
                )
            )
                .to.be.rejectedWith(Error)
                .and.eventually.have.property('files')
                .that.has.length(1);
        });

        withDir.test('Check fails when the manifest would change', async ctx => {
            await populateFile(files[0], { ...ctx.options, manifest: null });

            await expect(
                populateFile(files[0], { ...ctx.options, check: true })
            ).to.be.rejectedWith(Error, 'manifest.json');
        });
    });
});
