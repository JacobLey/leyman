import { symlink } from 'node:fs/promises';
import Path from 'node:path';
import { expect } from '@leyman/expect';
import { barrelify, BarrelifyError, BarrelifyNoBarrelsError } from 'barrelify';
import { beforeEach, suite, test } from 'mocha-chain';
import { barrel, createTmpDir, HEADER } from './lib/fixtures.js';

const rootDir = Path.join(import.meta.filename, '../../..');

const moduleFiles = {
    'a.ts': '',
    'b.cts': '',
    'c.mts': '',
    'index.ts': HEADER,
    'index.cts': HEADER,
    'index.mts': HEADER,
};

suite('barrelify', () => {
    suite('Package fixtures', () => {
        test('Reports out of sync files', async () => {
            expect(
                await barrelify({
                    cwd: rootDir,
                    dryRun: true,
                    ignore: ['foo'],
                })
            ).to.deep.equal([Path.join(rootDir, 'test/data/wrong/index.ts')]);
        });

        test('Accepts readonly ignore, and options set to undefined', async () => {
            const ignore = ['**/wrong/*'] as const;
            expect(
                await barrelify({
                    cwd: rootDir,
                    check: undefined,
                    unsafeCheckInCi: undefined,
                    dryRun: undefined,
                    ignore,
                })
            ).to.deep.equal([]);
            expect(
                await barrelify({
                    cwd: rootDir,
                    dryRun: true,
                    ignore: undefined,
                })
            ).to.deep.equal([Path.join(rootDir, 'test/data/wrong/index.ts')]);
        });

        test('Accepts a file as cwd', async () => {
            expect(
                await barrelify({
                    check: false,
                    cwd: './bin.mjs',
                    ignore: ['**/wrong/*'],
                })
            ).to.deep.equal([]);
        });
    });

    suite('Module type', () => {
        const withTmpDir = beforeEach(createTmpDir);
        withTmpDir.afterEach(async ctx => {
            await ctx.tmpDir.cleanup();
        });

        withTmpDir.test('"type": "module" package', async ctx => {
            await ctx.writeFiles({
                'package.json': JSON.stringify({ type: 'module' }),
                ...moduleFiles,
            });

            expect(await barrelify({ check: false, cwd: ctx.tmpDir.path })).to.have.members([
                ctx.resolve('index.cts'),
                ctx.resolve('index.mts'),
                ctx.resolve('index.ts'),
            ]);

            expect(await ctx.read('index.ts')).to.equal(
                barrel(
                    "export * from './a.js';",
                    "export * from './b.cjs';",
                    "export * from './c.mjs';"
                )
            );
            expect(await ctx.read('index.cts')).to.equal(barrel("export * from './b.cjs';"));
            expect(await ctx.read('index.mts')).to.equal(
                barrel(
                    "export * from './a.js';",
                    "export * from './b.cjs';",
                    "export * from './c.mjs';"
                )
            );
        });

        for (const [name, packageJson] of [
            [
                '"type": "commonjs" package',
                { 'package.json': JSON.stringify({ type: 'commonjs' }) },
            ],
            ['Package without type', { 'package.json': JSON.stringify({ name: 'no-type' }) }],
            ['No package.json', {}],
        ] as const) {
            withTmpDir.test(name, async ctx => {
                await ctx.writeFiles({ ...packageJson, ...moduleFiles });

                await barrelify({ check: false, cwd: ctx.tmpDir.path });

                expect(await ctx.read('index.ts')).to.equal(
                    barrel("export * from './a.js';", "export * from './b.cjs';")
                );
                expect(await ctx.read('index.cts')).to.equal(
                    barrel("export * from './a.js';", "export * from './b.cjs';")
                );
                expect(await ctx.read('index.mts')).to.equal(
                    barrel(
                        "export * from './a.js';",
                        "export * from './b.cjs';",
                        "export * from './c.mjs';"
                    )
                );
            });
        }

        withTmpDir.test('Uses nearest package.json', async ctx => {
            await ctx.writeFiles({
                'package.json': JSON.stringify({ type: 'commonjs' }),
                'nested/package.json': JSON.stringify({ type: 'module' }),
                'nested/a.ts': '',
                'nested/b.cts': '',
                'nested/index.cts': HEADER,
            });

            await barrelify({ check: false, cwd: ctx.tmpDir.path });

            expect(await ctx.read('nested/index.cts')).to.equal(barrel("export * from './b.cjs';"));
        });

        withTmpDir.test('Malformed nearest package.json throws', async ctx => {
            await ctx.writeFiles({
                'package.json': JSON.stringify({ type: 'module' }),
                'nested/package.json': '{ "type": "commonjs", }',
                'nested/a.ts': '',
                'nested/index.ts': HEADER,
            });

            await expect(barrelify({ check: false, cwd: ctx.tmpDir.path })).to.be.rejectedWith(
                Error,
                'Invalid package config'
            );
            expect(await ctx.read('nested/index.ts')).to.equal(HEADER);
        });
    });

    suite('Barrel content', () => {
        const withTmpDir = beforeEach(createTmpDir);
        withTmpDir.afterEach(async ctx => {
            await ctx.tmpDir.cleanup();
        });

        withTmpDir.test('Up to date files are not reported or rewritten', async ctx => {
            const content = barrel("export * from './a.js';");
            await ctx.writeFiles({ 'a.ts': '', 'index.ts': content });

            expect(await barrelify({ check: false, cwd: ctx.tmpDir.path })).to.deep.equal([]);
            expect(await ctx.read('index.ts')).to.equal(content);
        });

        withTmpDir.test('Reports changed files in code-unit order', async ctx => {
            await ctx.writeFiles({
                'index.ts': HEADER,
                'a/index.ts': HEADER,
                'B/index.ts': HEADER,
                'a/b/index.ts': HEADER,
            });

            expect(await barrelify({ cwd: ctx.tmpDir.path, dryRun: true })).to.deep.equal([
                ctx.resolve('B/index.ts'),
                ctx.resolve('a/b/index.ts'),
                ctx.resolve('a/index.ts'),
                ctx.resolve('index.ts'),
            ]);
        });

        withTmpDir.test('Leaves index files without a marker alone', async ctx => {
            const content = `// Written by hand, not an ${HEADER.slice(3)}\nexport const barrel = '${HEADER}';\n`;
            await ctx.writeFiles({ 'a.ts': '', 'b/index.ts': HEADER, 'index.ts': content });

            expect(await barrelify({ check: false, cwd: ctx.tmpDir.path })).to.deep.equal([
                ctx.resolve('b/index.ts'),
            ]);
            expect(await ctx.read('index.ts')).to.equal(content);
        });

        withTmpDir.test('Drops exports of files that are gone, and sorts exports', async ctx => {
            await ctx.writeFiles({
                'b.ts': '',
                'a.ts': '',
                'index.ts': `${HEADER}\n\nexport * from './removed.js';\nexport * from './b.js';\n`,
            });

            await barrelify({ check: false, cwd: ctx.tmpDir.path });

            expect(await ctx.read('index.ts')).to.equal(
                barrel("export * from './a.js';", "export * from './b.js';")
            );
        });

        withTmpDir.test('Preserves type-only exports', async ctx => {
            await ctx.writeFiles({
                'a.ts': '',
                'b.ts': '',
                'c.cts': '',
                'index.ts': barrel("export type * from './a.js';", "export type * from './c.cts';"),
            });

            await barrelify({ check: false, cwd: ctx.tmpDir.path });

            expect(await ctx.read('index.ts')).to.equal(
                barrel(
                    "export type * from './a.js';",
                    "export * from './b.js';",
                    "export type * from './c.cjs';"
                )
            );
        });

        withTmpDir.test('Preserves type-only exports in another style', async ctx => {
            await ctx.writeFiles({
                'a.ts': '',
                'b.ts': '',
                'index.ts': `${HEADER}\n\nexport type * from "./a.js"\nexport * from "./b.js"\n`,
            });

            await barrelify({ check: false, cwd: ctx.tmpDir.path });

            expect(await ctx.read('index.ts')).to.equal(
                barrel("export type * from './a.js';", "export * from './b.js';")
            );
        });

        withTmpDir.test("Refuses lines it doesn't write, before writing anything", async ctx => {
            const byHand = barrel("export * from './a.js';", '', 'export const version = 1;');
            await ctx.writeFiles({
                'a.ts': '',
                'index.ts': HEADER,
                'b/index.ts': byHand,
                'c/index.ts': `${HEADER}\n// Why\nexport { default as Foo } from './foo.js';\n`,
            });

            for (const options of [{}, { check: false }, { dryRun: true }]) {
                const thrown: unknown = await expect(
                    barrelify({ ...options, cwd: ctx.tmpDir.path })
                ).to.be.rejectedWith(
                    Error,
                    /^Everything below the marker of a barrel is replaced, .+ or remove the marker/v
                );
                expect(thrown)
                    .to.have.property('message')
                    .that.satisfies((message: string) =>
                        message.endsWith(
                            [
                                '',
                                `${ctx.resolve('b/index.ts')}:5: export const version = 1;`,
                                `${ctx.resolve('c/index.ts')}:2: // Why`,
                                `${ctx.resolve('c/index.ts')}:3: export { default as Foo } from './foo.js';`,
                            ].join('\n')
                        )
                    );
            }
            expect(await ctx.read('index.ts')).to.equal(HEADER);
            expect(await ctx.read('b/index.ts')).to.equal(byHand);
        });

        withTmpDir.test('Exports .tsx files and manages index.tsx', async ctx => {
            await ctx.writeFiles({
                'package.json': JSON.stringify({ type: 'module' }),
                'Button.tsx': '',
                'util.ts': '',
                'index.tsx': barrel("export type * from './util.js';"),
                'index.cts': HEADER,
            });

            await barrelify({ check: false, cwd: ctx.tmpDir.path });

            expect(await ctx.read('index.tsx')).to.equal(
                barrel("export * from './Button.js';", "export type * from './util.js';")
            );
            // `.tsx` is ESM in a module package, so CommonJS can't re-export it
            expect(await ctx.read('index.cts')).to.equal(barrel());
        });

        withTmpDir.test('A .ts and .tsx file of the same name export once', async ctx => {
            await ctx.writeFiles({ 'a.ts': '', 'a.tsx': '', 'index.ts': HEADER });

            await barrelify({ check: false, cwd: ctx.tmpDir.path });

            expect(await ctx.read('index.ts')).to.equal(barrel("export * from './a.js';"));
        });

        withTmpDir.test('Skips declaration files', async ctx => {
            await ctx.writeFiles({
                'a.ts': '',
                'globals.d.ts': '',
                'types.d.cts': '',
                'app.d.css.ts': '',
                'index.ts': HEADER,
            });

            await barrelify({ check: false, cwd: ctx.tmpDir.path });

            expect(await ctx.read('index.ts')).to.equal(barrel("export * from './a.js';"));
        });

        withTmpDir.test('A file name with a quote is escaped, and can be type-only', async ctx => {
            const line = String.raw`* from './it\'s.js';`;
            await ctx.writeFiles({ "it's.ts": '', 'index.ts': HEADER });

            await barrelify({ check: false, cwd: ctx.tmpDir.path });
            expect(await ctx.read('index.ts')).to.equal(barrel(`export ${line}`));

            await ctx.writeFiles({ 'index.ts': barrel(`export type ${line}`) });
            expect(await barrelify({ check: false, cwd: ctx.tmpDir.path })).to.deep.equal([]);
        });

        withTmpDir.test('A barrel checked out with CRLF line breaks is up to date', async ctx => {
            const content = barrel("export type * from './a.js';", "export * from './b.js';");
            await ctx.writeFiles({
                'a.ts': '',
                'b.ts': '',
                'index.ts': content.replaceAll('\n', '\r\n'),
            });

            expect(await barrelify({ check: false, cwd: ctx.tmpDir.path })).to.deep.equal([]);
        });

        withTmpDir.test(
            'Accepts spaces after a marker, and a byte order mark before it',
            async ctx => {
                await ctx.writeFiles({
                    'a/index.ts': '',
                    'index.ts': `\u{FEFF}${HEADER} subdirectories \r\n`,
                });

                await barrelify({ check: false, cwd: ctx.tmpDir.path });

                expect(await ctx.read('index.ts')).to.equal(
                    `${HEADER} subdirectories\n\nexport * from './a/index.js';\n`
                );
            }
        );

        withTmpDir.test('Refuses stray markers, before writing anything', async ctx => {
            await ctx.writeFiles({
                'a.ts': '',
                'index.ts': HEADER,
                'b/index.ts': `${HEADER}LED by hand\n`,
                'c/index.ts': `${HEADER} Subdirectories\n`,
                'd/index.ts': `// eslint-disable\r\n${HEADER}\r\n`,
                'e/index.cts': '//AUTO-BARREL',
                'f/index.mts': '/* auto_barrel */\n',
                'g/index.tsx': `\n\n// Auto barrel subdirs\n`,
            });

            await expect(barrelify({ check: false, cwd: ctx.tmpDir.path })).to.be.rejectedWith(
                [
                    'The first line of a barrel must be exactly "// AUTO-BARREL" or "// AUTO-BARREL subdirectories". Correct these lines, or remove them if the file is not a barrel:',
                    `${ctx.resolve('b/index.ts')}:1: // AUTO-BARRELLED by hand`,
                    `${ctx.resolve('c/index.ts')}:1: // AUTO-BARREL Subdirectories`,
                    `${ctx.resolve('d/index.ts')}:2: // AUTO-BARREL`,
                    `${ctx.resolve('e/index.cts')}:1: //AUTO-BARREL`,
                    `${ctx.resolve('f/index.mts')}:1: /* auto_barrel */`,
                    `${ctx.resolve('g/index.tsx')}:3: // Auto barrel subdirs`,
                ].join('\n')
            );
            expect(await ctx.read('index.ts')).to.equal(HEADER);
        });

        withTmpDir.test('Refuses to find no barrel, unless unsafeAllowNone', async ctx => {
            await ctx.writeFiles({ 'a.ts': '', 'index.ts': "export * from './a.js';\n" });
            const { path: cwd } = ctx.tmpDir;

            for (const options of [{}, { check: false }, { dryRun: true }]) {
                const thrown: unknown = await expect(
                    barrelify({ ...options, cwd })
                ).to.be.rejectedWith(
                    BarrelifyNoBarrelsError,
                    `No barrel files in ${cwd}. Pass \`unsafeAllowNone: true\` to accept a directory without any.`
                );
                expect(thrown).to.be.instanceOf(BarrelifyError);
                expect(thrown).to.have.property('cwd', cwd);

                expect(await barrelify({ ...options, cwd, unsafeAllowNone: true })).to.deep.equal(
                    []
                );
            }
        });

        withTmpDir.test('Only exports sibling files', async ctx => {
            await ctx.writeFiles({
                'a.ts': '',
                'a.js': '',
                'README.md': '',
                'index.ts': HEADER,
                'sub/b.ts': '',
                'sub/index.ts': HEADER,
            });

            expect(await barrelify({ check: false, cwd: ctx.tmpDir.path })).to.have.members([
                ctx.resolve('index.ts'),
                ctx.resolve('sub/index.ts'),
            ]);

            expect(await ctx.read('index.ts')).to.equal(barrel("export * from './a.js';"));
            expect(await ctx.read('sub/index.ts')).to.equal(barrel("export * from './b.js';"));
        });
    });

    suite('Subdirectories', () => {
        const withTmpDir = beforeEach(createTmpDir);
        withTmpDir.afterEach(async ctx => {
            await ctx.tmpDir.cleanup();
        });

        const marker = '// AUTO-BARREL subdirectories';

        withTmpDir.test('Re-exports subdirectories with an index file', async ctx => {
            await ctx.writeFiles({
                '.gitignore': 'ignored/\n',
                'a.ts': '',
                'index.ts': `${marker}\nexport type * from './types/index.js';\n`,
                'sub/index.ts': '',
                'sub/b.ts': '',
                'types/index.ts': '',
                'no-index/c.ts': '',
                'ignored/index.ts': '',
                'node_modules/dep/index.ts': '',
                'deep/er/index.ts': '',
            });

            expect(await barrelify({ check: false, cwd: ctx.tmpDir.path })).to.deep.equal([
                ctx.resolve('index.ts'),
            ]);
            expect(await ctx.read('index.ts')).to.equal(
                [
                    marker,
                    '',
                    "export * from './a.js';",
                    "export * from './sub/index.js';",
                    "export type * from './types/index.js';",
                    '',
                ].join('\n')
            );
            expect(await barrelify({ cwd: ctx.tmpDir.path, dryRun: true })).to.deep.equal([]);
        });

        withTmpDir.test('Follows the module system', async ctx => {
            await ctx.writeFiles({
                'package.json': JSON.stringify({ type: 'commonjs' }),
                'index.cts': marker,
                'cjs/index.cts': '',
                'esm/index.mts': '',
            });

            await barrelify({ check: false, cwd: ctx.tmpDir.path });

            expect(await ctx.read('index.cts')).to.equal(
                [marker, '', "export * from './cjs/index.cjs';", ''].join('\n')
            );
        });
    });

    suite('Options', () => {
        const withTmpDir = beforeEach(createTmpDir);
        withTmpDir.afterEach(async ctx => {
            await ctx.tmpDir.cleanup();
        });

        withTmpDir.test('Dry run reports without writing', async ctx => {
            await ctx.writeFiles({ 'a.ts': '', 'index.ts': HEADER });

            expect(await barrelify({ cwd: ctx.tmpDir.path, dryRun: true })).to.deep.equal([
                ctx.resolve('index.ts'),
            ]);
            expect(await ctx.read('index.ts')).to.equal(HEADER);
        });

        withTmpDir.test('Ignores matching index files', async ctx => {
            await ctx.writeFiles({
                'posix/a.ts': '',
                'posix/index.ts': HEADER,
                'win/a.ts': '',
                'win/index.ts': HEADER,
                'kept/a.ts': '',
                'kept/index.ts': HEADER,
            });

            expect(
                await barrelify({
                    check: false,
                    cwd: ctx.tmpDir.path,
                    ignore: ['posix/**', String.raw`win\**`],
                })
            ).to.deep.equal([ctx.resolve('kept/index.ts')]);
            expect(await ctx.read('posix/index.ts')).to.equal(HEADER);
            expect(await ctx.read('win/index.ts')).to.equal(HEADER);
        });

        withTmpDir.test('Skips node_modules and gitignored files', async ctx => {
            await ctx.writeFiles({
                '.gitignore': 'ignored/\ngenerated.ts\n',
                'a.ts': '',
                'generated.ts': '',
                'index.ts': HEADER,
                'ignored/a.ts': '',
                'ignored/index.ts': HEADER,
                'node_modules/pkg/a.ts': '',
                'node_modules/pkg/index.ts': HEADER,
            });

            expect(await barrelify({ check: false, cwd: ctx.tmpDir.path })).to.deep.equal([
                ctx.resolve('index.ts'),
            ]);
            expect(await ctx.read('index.ts')).to.equal(barrel("export * from './a.js';"));
            expect(await ctx.read('ignored/index.ts')).to.equal(HEADER);
            expect(await ctx.read('node_modules/pkg/index.ts')).to.equal(HEADER);
        });

        withTmpDir.test('Applies nested .gitignore files to their own directory', async ctx => {
            await ctx.writeFiles({
                'a.ts': '',
                'generated.ts': '',
                'index.ts': HEADER,
                'sub/.gitignore': 'generated.ts\n',
                'sub/a.ts': '',
                'sub/generated.ts': '',
                'sub/index.ts': HEADER,
            });

            await barrelify({ check: false, cwd: ctx.tmpDir.path });

            expect(await ctx.read('index.ts')).to.equal(
                barrel("export * from './a.js';", "export * from './generated.js';")
            );
            expect(await ctx.read('sub/index.ts')).to.equal(barrel("export * from './a.js';"));
        });

        withTmpDir.test('Re-includes files negated by a .gitignore', async ctx => {
            await ctx.writeFiles({
                '.gitignore': '*.gen.ts\n!kept.gen.ts\n',
                'dropped.gen.ts': '',
                'kept.gen.ts': '',
                'index.ts': HEADER,
            });

            await barrelify({ check: false, cwd: ctx.tmpDir.path });

            expect(await ctx.read('index.ts')).to.equal(barrel("export * from './kept.gen.js';"));
        });

        withTmpDir.test('Applies .gitignore files above cwd up to the git root', async ctx => {
            await ctx.writeFiles({
                '.git/HEAD': '',
                '.gitignore': 'generated.ts\n',
                'pkg/a.ts': '',
                'pkg/generated.ts': '',
                'pkg/index.ts': HEADER,
            });

            await barrelify({ check: false, cwd: ctx.resolve('pkg') });

            expect(await ctx.read('pkg/index.ts')).to.equal(barrel("export * from './a.js';"));
        });

        withTmpDir.test('Accepts a .git file as the git root', async ctx => {
            await ctx.writeFiles({
                '.git': 'gitdir: ../.git/worktrees/repo\n',
                '.gitignore': 'generated.ts\n',
                'pkg/a.ts': '',
                'pkg/generated.ts': '',
                'pkg/index.ts': HEADER,
            });

            await barrelify({ check: false, cwd: ctx.resolve('pkg') });

            expect(await ctx.read('pkg/index.ts')).to.equal(barrel("export * from './a.js';"));
        });

        withTmpDir.test('Skips .gitignore files above the git root', async ctx => {
            await ctx.writeFiles({
                '.gitignore': 'generated.ts\n',
                'repo/.git/HEAD': '',
                'repo/a.ts': '',
                'repo/generated.ts': '',
                'repo/index.ts': HEADER,
            });

            await barrelify({ check: false, cwd: ctx.resolve('repo') });

            expect(await ctx.read('repo/index.ts')).to.equal(
                barrel("export * from './a.js';", "export * from './generated.js';")
            );
        });

        withTmpDir.test(
            'Applies cwd .gitignore to subdirectories outside a git repository',
            async ctx => {
                await ctx.writeFiles({
                    '.gitignore': 'generated.ts\n',
                    'sub/a.ts': '',
                    'sub/generated.ts': '',
                    'sub/index.ts': HEADER,
                });

                await barrelify({ check: false, cwd: ctx.tmpDir.path });

                expect(await ctx.read('sub/index.ts')).to.equal(barrel("export * from './a.js';"));
            }
        );

        withTmpDir.test('Skips .gitignore files above cwd outside a git repository', async ctx => {
            await ctx.writeFiles({
                '.gitignore': 'generated.ts\n',
                'pkg/a.ts': '',
                'pkg/generated.ts': '',
                'pkg/index.ts': HEADER,
            });

            await barrelify({ check: false, cwd: ctx.resolve('pkg') });

            expect(await ctx.read('pkg/index.ts')).to.equal(
                barrel("export * from './a.js';", "export * from './generated.js';")
            );
        });

        withTmpDir.test('Does not search linked directories', async ctx => {
            await ctx.writeFiles({
                'outside/index.ts': HEADER,
                'cwd/a.ts': '',
                'cwd/index.ts': `${HEADER} subdirectories`,
            });
            await symlink('../outside', ctx.resolve('cwd/linked'));
            await symlink('..', ctx.resolve('cwd/parent'));

            expect(await barrelify({ check: false, cwd: ctx.resolve('cwd') })).to.deep.equal([
                ctx.resolve('cwd/index.ts'),
            ]);
            expect(await ctx.read('outside/index.ts')).to.equal(HEADER);
            // One is still exported, as the import works
            expect(await ctx.read('cwd/index.ts')).to.equal(
                [
                    `${HEADER} subdirectories`,
                    '',
                    "export * from './a.js';",
                    "export * from './linked/index.js';",
                    '',
                ].join('\n')
            );
        });

        withTmpDir.test('Defaults to process cwd', async ctx => {
            await ctx.writeFiles({ 'a.ts': '', 'index.ts': HEADER });

            const originalCwd = process.cwd();
            process.chdir(ctx.tmpDir.path);
            try {
                expect(await barrelify({ check: false })).to.deep.equal([
                    Path.join(process.cwd(), 'index.ts'),
                ]);
            } finally {
                process.chdir(originalCwd);
            }
            expect(await ctx.read('index.ts')).to.equal(barrel("export * from './a.js';"));
        });
    });

    suite('Exclude', () => {
        const withTmpDir = beforeEach(createTmpDir);
        withTmpDir.afterEach(async ctx => {
            await ctx.tmpDir.cleanup();
        });

        suite('Test files beside components', () => {
            const withComponents = withTmpDir.beforeEach(async ctx => {
                await ctx.writeFiles({
                    'package.json': JSON.stringify({ type: 'module' }),
                    'components/Button.tsx': '',
                    'components/Button.test.tsx': '',
                    'components/index.ts': HEADER,
                });
            });

            withComponents.test('Leaves matched files out of barrels', async ctx => {
                await barrelify({ check: false, cwd: ctx.tmpDir.path, exclude: ['**/*.test.tsx'] });

                expect(await ctx.read('components/index.ts')).to.equal(
                    barrel("export * from './Button.js';")
                );
            });

            withComponents.test('Accepts Windows separators', async ctx => {
                await barrelify({
                    check: false,
                    cwd: ctx.tmpDir.path,
                    exclude: [String.raw`components\*.test.tsx`],
                });

                expect(await ctx.read('components/index.ts')).to.equal(
                    barrel("export * from './Button.js';")
                );
            });

            withComponents.test('Matches files, not directories', async ctx => {
                await barrelify({ check: false, cwd: ctx.tmpDir.path, exclude: ['components'] });

                expect(await ctx.read('components/index.ts')).to.equal(
                    barrel("export * from './Button.js';", "export * from './Button.test.js';")
                );
            });

            withComponents.test('Ignore does not leave files out of barrels', async ctx => {
                await barrelify({ check: false, cwd: ctx.tmpDir.path, ignore: ['**/*.test.tsx'] });

                expect(await ctx.read('components/index.ts')).to.equal(
                    barrel("export * from './Button.js';", "export * from './Button.test.js';")
                );
            });
        });

        withTmpDir.test('A matched subdirectory index leaves the subdirectory out', async ctx => {
            await ctx.writeFiles({
                'a.ts': '',
                'index.ts': '// AUTO-BARREL subdirectories',
                'generated/index.ts': HEADER,
                'generated/b.ts': '',
            });

            await barrelify({
                check: false,
                cwd: ctx.tmpDir.path,
                exclude: ['generated/index.ts'],
            });

            expect(await ctx.read('index.ts')).to.equal(
                ['// AUTO-BARREL subdirectories', '', "export * from './a.js';", ''].join('\n')
            );
            // Still a barrel itself: only `ignore` skips index files
            expect(await ctx.read('generated/index.ts')).to.equal(
                barrel("export * from './b.js';")
            );
        });
    });
});
