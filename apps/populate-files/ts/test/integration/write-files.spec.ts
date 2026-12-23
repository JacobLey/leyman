import fs from 'node:fs/promises';
import { syncBuiltinESMExports } from 'node:module';
import Path from 'node:path';
import { dir } from 'tmp-promise';
import { expect } from '@leyman/expect';
import { beforeEach, suite } from 'mocha-chain';
import { populateFile, populateFiles } from 'populate-files';

const { chmod, lstat, mkdir, readdir, readFile, readlink, rename, stat, symlink, writeFile } = {
    ...fs,
};

const options = { check: false, manifest: 'manifest.json' } as const;

/**
 * Have functions of `node:fs/promises` replaced for every module, for failures a test can't cause for real as root.
 *
 * @param replacements - functions to use instead
 */
const replaceFs = (replacements: Partial<typeof fs>): void => {
    Object.assign(fs, replacements);
    syncBuiltinESMExports();
};

const failing = (code: string) => async (): Promise<never> => {
    throw Object.assign(new Error(code), { code });
};

suite('Writing files', () => {
    const original = { ...fs };

    const withTmpDir = beforeEach(async () => {
        const tmpDir = await dir({ prefix: 'populate-files-write', unsafeCleanup: true });
        const cwd = tmpDir.path;
        return {
            tmpDir,
            cwd,
            write: async (path: string, content: string): Promise<void> => {
                await writeFile(Path.join(cwd, path), content);
            },
            read: async (path: string): Promise<string> => readFile(Path.join(cwd, path), 'utf8'),
        };
    });

    withTmpDir.afterEach(async ({ tmpDir }) => {
        replaceFs(original);
        await tmpDir.cleanup();
    });

    withTmpDir.test('Replaces a file rather than writing over it', async ({ cwd, write, read }) => {
        await write('a.txt', 'old');
        const reader = await fs.open(Path.join(cwd, 'a.txt'));

        await populateFile({ filePath: 'a.txt', content: 'new' }, { check: false, cwd });

        const readContent = await reader.readFile('utf8');
        await reader.close();
        // A program that had the file open still reads all of the old content
        expect(readContent).to.equal('old');
        expect(await read('a.txt')).to.equal('new');
        expect(await readdir(cwd)).to.deep.equal(['a.txt']);
    });

    withTmpDir.test(
        'Leaves a manifest that has CRLF line breaks as it is',
        async ({ cwd, read, write }) => {
            const files = [{ filePath: 'a.txt', content: 'a\n' }];
            await populateFiles(files, { ...options, cwd });
            const manifest = await read('manifest.json');
            await write('manifest.json', manifest.replaceAll('\n', '\r\n'));

            await expect(
                populateFiles(files, { ...options, cwd, check: true })
            ).to.eventually.deep.equal([
                { filePath: Path.join(cwd, 'a.txt'), updated: false },
                { filePath: Path.join(cwd, 'manifest.json'), updated: false },
            ]);
        }
    );

    withTmpDir.test('Keeps the mode of a file', async ({ cwd, write }) => {
        await write('a.sh', 'old');
        // The umask would take group write away
        await chmod(Path.join(cwd, 'a.sh'), 0o775);

        await populateFiles(
            [
                { filePath: 'a.sh', content: 'new' },
                { filePath: 'b.txt', content: 'new' },
            ],
            { check: false, cwd }
        );

        const { mode } = await stat(Path.join(cwd, 'a.sh'));
        expect(mode).to.equal(fs.constants.S_IFREG + 0o775);
        await write('other.txt', '');
        const [created, expected] = await Promise.all([
            stat(Path.join(cwd, 'b.txt')),
            stat(Path.join(cwd, 'other.txt')),
        ]);
        expect(created.mode).to.equal(expected.mode);
    });

    withTmpDir.test('Writes the target of a link, and keeps the link', async ({ cwd, read }) => {
        await mkdir(Path.join(cwd, 'real'));
        await writeFile(Path.join(cwd, 'real/a.txt'), 'old');
        await symlink('real/a.txt', Path.join(cwd, 'a.txt'));
        // Two links to a file that doesn't exist yet
        await symlink('../c.txt', Path.join(cwd, 'real/b.txt'));
        await symlink('real/b.txt', Path.join(cwd, 'b.txt'));

        await populateFiles(
            [
                { filePath: 'a.txt', content: 'new a' },
                { filePath: 'b.txt', content: 'new b' },
            ],
            { check: false, cwd }
        );

        expect(await readlink(Path.join(cwd, 'a.txt'))).to.equal('real/a.txt');
        expect(await readlink(Path.join(cwd, 'b.txt'))).to.equal('real/b.txt');
        const target = await lstat(Path.join(cwd, 'real/a.txt'));
        expect(target.isFile()).to.equal(true);
        expect(await read('real/a.txt')).to.equal('new a');
        expect(await read('c.txt')).to.equal('new b');
    });

    withTmpDir.test('Fails on a link into a missing directory', async ({ cwd }) => {
        await symlink('missing/a.txt', Path.join(cwd, 'a.txt'));

        await expect(
            populateFile({ filePath: 'a.txt', content: 'new' }, { check: false, cwd })
        ).to.eventually.be.rejected.with.property('code', 'ENOENT');
    });

    withTmpDir.test('Writes to a device rather than replacing it', async ({ cwd }) => {
        await expect(
            populateFile({ filePath: '/dev/null', content: 'new' }, { check: false, cwd })
        ).to.eventually.deep.equal({
            filePath: '/dev/null',
            updated: true,
            reason: 'content-changed',
        });
        const device = await stat('/dev/null');
        expect(device.isCharacterDevice()).to.equal(true);
    });

    withTmpDir.test(
        'Leaves every file as it was when one of them can not be written',
        async ({ cwd, read }) => {
            await populateFiles(
                [
                    { filePath: 'a.txt', content: 'old a' },
                    { filePath: 'stale.txt', content: 'stale' },
                ],
                { ...options, cwd }
            );
            const manifest = await read('manifest.json');
            // Its directory can't be created, as a link that leads nowhere is in the way
            await symlink('missing/dir', Path.join(cwd, 'dir'));

            await expect(
                populateFiles(
                    [
                        { filePath: 'dir/b.txt', content: 'b' },
                        { filePath: 'a.txt', content: 'new a' },
                    ],
                    { ...options, cwd, clean: true }
                )
            ).to.eventually.be.rejected.with.property('code', 'ENOENT');

            expect(await read('a.txt')).to.equal('old a');
            expect(await read('stale.txt')).to.equal('stale');
            expect(await read('manifest.json')).to.equal(manifest);
            expect(await readdir(cwd)).to.have.members([
                'a.txt',
                'dir',
                'manifest.json',
                'stale.txt',
            ]);
        }
    );

    withTmpDir.test(
        'Leaves every file as it was when the disk is full',
        async ({ cwd, write, read }) => {
            await write('a.txt', 'old');
            replaceFs({
                writeFile: async (path, content, writeOptions) => {
                    await writeFile(path, content, writeOptions);
                    return failing('ENOSPC')();
                },
            });

            await expect(
                populateFile({ filePath: 'a.txt', content: 'new' }, { check: false, cwd })
            ).to.eventually.be.rejected.with.property('code', 'ENOSPC');

            expect(await read('a.txt')).to.equal('old');
            expect(await readdir(cwd)).to.deep.equal(['a.txt']);
        }
    );

    withTmpDir.test('Refuses to replace a read-only file', async ({ cwd, write, read }) => {
        await write('a.txt', 'old');
        replaceFs({ access: failing('EACCES') });

        await expect(
            populateFile({ filePath: 'a.txt', content: 'new' }, { check: false, cwd })
        ).to.eventually.be.rejected.with.property('code', 'EACCES');

        expect(await read('a.txt')).to.equal('old');
    });

    withTmpDir.test(
        'Finishes on the next run after stopping before the manifest',
        async ({ cwd, read }) => {
            const first = [
                { filePath: 'a.txt', content: 'old a' },
                { filePath: 'b.txt', content: 'old b' },
                { filePath: 'stale.txt', content: 'stale' },
            ];
            const second = [
                { filePath: 'a.txt', content: 'new a' },
                { filePath: 'b.txt', content: 'new b' },
            ];
            await populateFiles(first, { ...options, cwd });
            const manifest = await read('manifest.json');
            replaceFs({
                rename: async (from, to) =>
                    Path.basename(String(to)) === 'b.txt' ? failing('EIO')() : rename(from, to),
            });

            await expect(
                populateFiles(second, { ...options, cwd, clean: true })
            ).to.eventually.be.rejected.with.property('code', 'EIO');

            // Changes are made in order, so those after the failure are not
            expect(await read('a.txt')).to.equal('new a');
            expect(await read('b.txt')).to.equal('old b');
            expect(await read('stale.txt')).to.equal('stale');
            expect(await read('manifest.json')).to.equal(manifest);

            replaceFs(original);
            await populateFiles(second, { ...options, cwd, clean: true });

            expect(await readdir(cwd)).to.have.members(['a.txt', 'b.txt', 'manifest.json']);
            expect(await read('b.txt')).to.equal('new b');
        }
    );

    for (const [description, replacements] of [
        // In a read-only directory, or one that is mounted read-only
        ['no file can be created beside it', { chmod: failing('EACCES') }],
        // Mounted by itself in a container, or open in another program on Windows
        ['it can not be replaced', { rename: failing('EBUSY') }],
    ] as const) {
        withTmpDir.test(
            `Writes over an existing file when ${description}`,
            async ({ cwd, write, read }) => {
                await write('a.txt', 'old');
                replaceFs(replacements);

                await populateFile({ filePath: 'a.txt', content: 'new' }, { check: false, cwd });

                expect(await read('a.txt')).to.equal('new');
                expect(await readdir(cwd)).to.deep.equal(['a.txt']);
            }
        );
    }
});
