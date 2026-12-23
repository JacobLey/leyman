import { mkdir, mkdtemp, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import Path from 'node:path';
import { expectTypeOf } from 'expect-type';
import { expect } from '@leyman/expect';
import * as FindImport from 'find-import';
import { before, suite, test } from 'mocha-chain';

suite('findImport', () => {
    const dataDir = Path.join(import.meta.filename, '../../data');
    const originalDataDir = Path.join(dataDir, '../../test/data');

    const context = before(async () => {
        const [rootJs, subJs] = (await Promise.all([
            import(Path.join(dataDir, 'root.js')),
            import(Path.join(dataDir, 'sub/sub.cjs')),
        ])) as [unknown, unknown];

        return { rootJs, subJs };
    });

    context.test('Finds first module', async ({ rootJs }) => {
        const found = await FindImport.findImport('root.js', {
            cwd: dataDir,
        });

        expect(found).to.deep.equal({
            filePath: Path.join(dataDir, 'root.js'),
            content: rootJs,
        });
        expectTypeOf(found).toEqualTypeOf<{
            filePath: string;
            content: unknown;
        } | null>();
    });

    suite('Provide multiple file names', () => {
        context.test('up', async ({ subJs }) => {
            const found = await FindImport.findImport(['root.js', 'sub.cjs'], {
                cwd: Path.join(dataDir, 'sub'),
            });

            expect(found).to.deep.equal({
                filePath: Path.join(dataDir, 'sub/sub.cjs'),
                content: subJs,
            });
        });

        context.test('down', async ({ rootJs }) => {
            const found = await FindImport.findImport(['root.js', 'sub.cjs'], {
                cwd: Path.join(dataDir, 'sub'),
                direction: 'down',
            });

            expect(found).to.deep.equal({
                filePath: Path.join(dataDir, 'root.js'),
                content: rootJs,
            });
        });

        context.test('readonly list', async ({ subJs }) => {
            const fileNames = ['root.js', 'sub.cjs'] as const;
            expectTypeOf(FindImport.findImport).toBeCallableWith(fileNames);

            const found = await FindImport.findImport(fileNames, {
                cwd: Path.join(dataDir, 'sub'),
            });

            expect(found).to.deep.equal({
                filePath: Path.join(dataDir, 'sub/sub.cjs'),
                content: subJs,
            });
        });

        context.test('startAt', async ({ subJs }) => {
            const found = await FindImport.findImport(['root.js', 'sub.cjs'], {
                cwd: Path.join(dataDir, 'sub'),
                startAt: Path.join(dataDir, 'sub'),
                direction: 'down',
            });

            expect(found).to.deep.equal({
                filePath: Path.join(dataDir, 'sub/sub.cjs'),
                content: subJs,
            });
        });

        test('cwd outside startAt finds nothing', async () => {
            expect(
                await FindImport.findImport(['root.js', 'sub.cjs'], {
                    cwd: dataDir,
                    startAt: Path.join(dataDir, 'sub'),
                })
            ).to.equal(null);
        });

        test('cwd beside startAt finds nothing', async () => {
            const parent = await mkdtemp(Path.join(tmpdir(), 'find-import-'));
            try {
                const [cwd, startAt] = [Path.join(parent, 'cwd'), Path.join(parent, 'start')];
                await Promise.all([mkdir(cwd), mkdir(startAt)]);
                await writeFile(Path.join(cwd, 'found.json'), '{}');

                expect(await FindImport.findImport('found.json', { cwd, startAt })).to.equal(null);
            } finally {
                await rm(parent, { recursive: true, force: true });
            }
        });

        for (const { name, cwd, startAt } of [
            { name: 'startAt', cwd: 'real/sub', startAt: 'link' },
            { name: 'cwd', cwd: 'link/sub', startAt: 'real' },
        ]) {
            test(`Finds cwd inside startAt when ${name} is a symbolic link`, async () => {
                const parent = await realpath(await mkdtemp(Path.join(tmpdir(), 'find-import-')));
                try {
                    await mkdir(Path.join(parent, 'real/sub'), { recursive: true });
                    await symlink(Path.join(parent, 'real'), Path.join(parent, 'link'), 'dir');
                    await writeFile(Path.join(parent, 'real/found.json'), '{ "found": true }');

                    expect(
                        await FindImport.findImport('found.json', {
                            cwd: Path.join(parent, cwd),
                            startAt: Path.join(parent, startAt),
                        })
                    ).to.deep.equal({
                        filePath: Path.join(parent, 'real/found.json'),
                        content: { found: true },
                    });
                } finally {
                    await rm(parent, { recursive: true, force: true });
                }
            });
        }

        test('Searches up to the root by default', async () => {
            // Outside process.cwd(), which must not limit the search
            const parent = await mkdtemp(Path.join(tmpdir(), 'find-import-'));
            try {
                const cwd = Path.join(parent, 'sub');
                await mkdir(cwd);
                await writeFile(Path.join(parent, 'found.json'), '{ "found": true }');

                expect(await FindImport.findImport('found.json', { cwd })).to.deep.equal({
                    filePath: Path.join(parent, 'found.json'),
                    content: { found: true },
                });
            } finally {
                await rm(parent, { recursive: true, force: true });
            }
        });

        context.test('directory', async ({ subJs }) => {
            const found = await FindImport.findImport([Path.join('sub', 'sub.cjs'), 'root.js'], {
                cwd: Path.join(dataDir, 'sub'),
                direction: 'down',
            });

            expect(found).to.deep.equal({
                filePath: Path.join(dataDir, 'sub/sub.cjs'),
                content: subJs,
            });
        });
    });

    test('Load json', async () => {
        const found = await FindImport.findImport(['root.json', 'second.json'], {
            cwd: Path.join(originalDataDir, 'sub'),
        });

        expect(found).to.deep.equal({
            filePath: Path.join(originalDataDir, 'root.json'),
            content: {
                kind: 'root-json',
            },
        });
    });

    suite('JSON is read on each call', () => {
        const withDir = before(async () => {
            const dir = Path.join(dataDir, 'fresh-json');
            await mkdir(dir, { recursive: true });
            return { dir };
        });
        withDir.after(async ({ dir }) => rm(dir, { recursive: true, force: true }));

        withDir.test('Sees an edit to the file', async ({ dir }) => {
            const filePath = Path.join(dir, 'edited.json');
            await writeFile(filePath, '{ "port": 3000 }');
            await FindImport.findImport('edited.json', { cwd: dir });
            await writeFile(filePath, '{ "port": 4000 }');

            expect(await FindImport.findImport('edited.json', { cwd: dir })).to.deep.equal({
                filePath,
                content: { port: 4000 },
            });
        });

        withDir.test('Gives each call its own object', async ({ dir }) => {
            await writeFile(Path.join(dir, 'shared.json'), '{ "port": 3000 }');
            const [first, second] = await Promise.all([
                FindImport.findImport('shared.json', { cwd: dir }),
                FindImport.findImport('shared.json', { cwd: dir }),
            ]);
            expect(first?.content).not.to.equal(second?.content);
        });

        withDir.test('Ignores a byte order mark', async ({ dir }) => {
            await writeFile(Path.join(dir, 'bom.json'), '\u{FEFF}{ "port": 3000 }');
            expect(await FindImport.findImport('bom.json', { cwd: dir }))
                .to.have.property('content')
                .that.deep.equals({ port: 3000 });
        });
    });

    test('A file that fails to load throws, rather than being skipped', async () => {
        const thrown: unknown = await expect(
            FindImport.findImport(['root.json', 'sub.json'], {
                cwd: Path.join(originalDataDir, 'sub'),
            })
        ).to.be.rejectedWith(Error, `Failed to load ${Path.join(originalDataDir, 'sub/sub.json')}`);
        expect(thrown).to.have.property('cause').that.is.an.instanceOf(SyntaxError);
    });

    test('Directories are not files', async () => {
        expect(await FindImport.findImport('sub', { cwd: originalDataDir })).to.equal(null);
    });

    test('Path with characters that are special in a URL', async () => {
        const dir = Path.join(dataDir, 'has#hash%20');
        await mkdir(dir, { recursive: true });
        try {
            await Promise.all([
                writeFile(Path.join(dir, 'special.json'), '{ "kind": "special" }'),
                writeFile(Path.join(dir, 'special.js'), "export const kind = 'special';\n"),
            ]);

            expect(await FindImport.findImport('special.json', { cwd: dir })).to.deep.equal({
                filePath: Path.join(dir, 'special.json'),
                content: { kind: 'special' },
            });
            expect(await FindImport.findImport('special.js', { cwd: dir }))
                .to.have.nested.property('content.kind')
                .that.equals('special');
        } finally {
            await rm(dir, { recursive: true, force: true });
        }
    });

    context.test('A directory named like .. is inside startAt', async ({ rootJs }) => {
        const dir = Path.join(dataDir, '..dots');
        await mkdir(dir, { recursive: true });
        try {
            expect(
                await FindImport.findImport('root.js', { cwd: dir, startAt: dataDir })
            ).to.deep.equal({
                filePath: Path.join(dataDir, 'root.js'),
                content: rootJs,
            });
        } finally {
            await rm(dir, { recursive: true, force: true });
        }
    });

    test('Not found', async () => {
        const notFound = await FindImport.findImport('does-not-exist.mjs');

        expect(notFound).to.equal(null);
    });
});
