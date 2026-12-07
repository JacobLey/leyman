import { stat, symlink, utimes } from 'node:fs/promises';
import { resolveConfigFile } from 'prettier';
import { expect } from '@leyman/expect';
import { beforeEach, suite } from 'mocha-chain';
import {
    countPrettierImports,
    createFormatters,
    createTmpCwd,
    formatted,
    unformatted,
} from '#test/unit/helpers.js';

suite('Prettier', () => {
    const withTmpCwd = beforeEach(createTmpCwd);
    withTmpCwd.afterEach(async ctx => {
        await ctx.restore();
    });

    suite('canUsePrettier', () => {
        withTmpCwd.test('Not installed', async () => {
            expect(
                await createFormatters({ prettier: false }).prettier.canUsePrettier(process.cwd())
            ).to.equal(0);
        });

        withTmpCwd.test('Installed without config', async () => {
            expect(await createFormatters().prettier.canUsePrettier(process.cwd())).to.equal(1);
        });

        withTmpCwd.test('Installed without config, without importing Prettier', async () => {
            const { importPrettier, imports } = countPrettierImports();

            expect(
                await createFormatters({ prettier: importPrettier }).prettier.canUsePrettier(
                    process.cwd()
                )
            ).to.equal(1);
            expect(imports()).to.equal(0);
        });

        withTmpCwd.test('Configured in current directory', async ctx => {
            await ctx.write('.prettierrc', '{}');

            expect(await createFormatters().prettier.canUsePrettier(process.cwd())).to.equal(2);
        });

        withTmpCwd.test('Configured in parent directory', async ctx => {
            await ctx.write('.prettierrc', '{}');
            await ctx.write('nested/file.js', '');
            process.chdir(ctx.resolve('nested'));

            expect(await createFormatters().prettier.canUsePrettier(process.cwd())).to.equal(2);
        });

        withTmpCwd.test('Configured in cwd, not the process working directory', async ctx => {
            await ctx.write('project/.prettierrc', '{}');

            expect(
                await createFormatters().prettier.canUsePrettier(ctx.resolve('project'))
            ).to.equal(2);
        });

        withTmpCwd.test(
            'package.json with a prettier key in cwd, not the process working directory',
            async ctx => {
                await ctx.write('project/package.json', '{"prettier": {}}');

                expect(
                    await createFormatters().prettier.canUsePrettier(ctx.resolve('project'))
                ).to.equal(2);
            }
        );

        withTmpCwd.test('package.yaml in cwd', async ctx => {
            await ctx.write('project/package.yaml', 'prettier: {}\n');

            expect(
                await createFormatters().prettier.canUsePrettier(ctx.resolve('project'))
            ).to.equal(2);
        });

        suite('Agrees with Prettier on what is a config', () => {
            const agrees = async (expected: 1 | 2): Promise<void> => {
                expect(await createFormatters().prettier.canUsePrettier(process.cwd())).to.equal(
                    expected
                );
                expect((await resolveConfigFile()) !== null).to.equal(expected === 2);
            };

            for (const name of [
                '.prettierrc',
                '.prettierrc.json',
                '.prettierrc.yml',
                '.prettierrc.yaml',
                '.prettierrc.json5',
                '.prettierrc.js',
                'prettier.config.js',
                '.prettierrc.ts',
                'prettier.config.ts',
                '.prettierrc.mjs',
                'prettier.config.mjs',
                '.prettierrc.mts',
                'prettier.config.mts',
                '.prettierrc.cjs',
                'prettier.config.cjs',
                '.prettierrc.cts',
                'prettier.config.cts',
                '.prettierrc.toml',
            ]) {
                withTmpCwd.test(name, async ctx => {
                    await ctx.write(name, '');

                    await agrees(2);
                });
            }

            withTmpCwd.test('package.json with a prettier key', async ctx => {
                await ctx.write('package.json', '{"prettier": {}}');

                await agrees(2);
            });

            withTmpCwd.test('package.json with a prettier key in a parent', async ctx => {
                await ctx.write('package.json', '{"prettier": {}}');
                await ctx.write('nested/package.json', '{}');
                process.chdir(ctx.resolve('nested'));

                await agrees(2);
            });

            withTmpCwd.test('package.json without a prettier key', async ctx => {
                await ctx.write('package.json', '{}');

                await agrees(1);
            });

            withTmpCwd.test('package.json that is not JSON', async ctx => {
                await ctx.write('package.json', '{');

                await agrees(1);
            });

            withTmpCwd.test('package.yaml with a prettier key', async ctx => {
                await ctx.write('package.yaml', 'prettier: {}\n');

                await agrees(2);
            });

            withTmpCwd.test('package.yaml without a prettier key', async ctx => {
                await ctx.write('package.yaml', 'name: a\n');

                await agrees(1);
            });
        });
    });

    suite('Formats files that .gitignore lists', () => {
        const withIgnored = withTmpCwd.beforeEach(async ctx => {
            await ctx.write('.prettierrc', '{}');
            await ctx.write('.gitignore', 'ignored/\n');
            await ctx.write('ignored/file.js', unformatted.js);
        });

        withIgnored.test('formatPrettierFiles', async ctx => {
            await createFormatters().prettier.formatPrettierFiles(
                [ctx.resolve('ignored/file.js')],
                { skipUnmatched: false, cwd: process.cwd() }
            );

            expect(await ctx.read('ignored/file.js')).to.equal(formatted.prettier);
        });

        withIgnored.test('formatPrettierText', async ctx => {
            expect(
                await createFormatters().prettier.formatPrettierText(
                    unformatted.js,
                    ctx.resolve('ignored/file.js'),
                    process.cwd()
                )
            ).to.equal(formatted.prettier);
        });

        withIgnored.test('.prettierignore still applies', async ctx => {
            await ctx.write('.prettierignore', 'ignored/\n');

            await createFormatters().prettier.formatPrettierFiles(
                [ctx.resolve('ignored/file.js')],
                { skipUnmatched: false, cwd: process.cwd() }
            );

            expect(await ctx.read('ignored/file.js')).to.equal(unformatted.js);
        });

        withIgnored.test('.prettierignore is read from cwd', async ctx => {
            await ctx.write('project/.prettierignore', 'file.js\n');
            await ctx.write('project/file.js', unformatted.js);

            await createFormatters().prettier.formatPrettierFiles(['file.js'], {
                skipUnmatched: false,
                cwd: ctx.resolve('project'),
            });

            expect(await ctx.read('project/file.js')).to.equal(unformatted.js);
        });

        withIgnored.test('.prettierignore returns text unchanged', async ctx => {
            await ctx.write('.prettierignore', 'ignored/\n');

            expect(
                await createFormatters().prettier.formatPrettierText(
                    unformatted.invalid,
                    ctx.resolve('ignored/file.js'),
                    process.cwd()
                )
            ).to.equal(unformatted.invalid);
        });
    });

    suite('formatPrettierFiles', () => {
        withTmpCwd.test('Reads .editorconfig', async ctx => {
            await ctx.write('.editorconfig', '[*]\nindent_style = tab\n');
            await ctx.write('file.js', unformatted.js);

            await createFormatters().prettier.formatPrettierFiles([ctx.resolve('file.js')], {
                skipUnmatched: false,
                cwd: process.cwd(),
            });

            expect(await ctx.read('file.js')).to.equal(formatted.biome);
        });

        withTmpCwd.test('Loads plugins named in the config', async ctx => {
            await ctx.write('.prettierrc', '{ "plugins": ["./plugin.mjs"] }');
            await ctx.write(
                'plugin.mjs',
                `
                    export const languages = [{ name: 'shout', parsers: ['shout'], extensions: ['.shout'] }];
                    export const parsers = {
                        shout: { parse: text => ({ text }), astFormat: 'shout', locStart: () => 0, locEnd: () => 0 },
                    };
                    export const printers = { shout: { print: path => path.node.text.trim().toUpperCase() } };
                `
            );
            await ctx.write('file.shout', '  hello  ');

            await createFormatters().prettier.formatPrettierFiles([ctx.resolve('file.shout')], {
                skipUnmatched: false,
                cwd: process.cwd(),
            });

            expect(await ctx.read('file.shout')).to.equal('HELLO');
        });

        withTmpCwd.test('Reads configuration afresh on each call', async ctx => {
            await ctx.write('file.js', unformatted.js);
            const { prettier } = createFormatters();

            await prettier.formatPrettierFiles([ctx.resolve('file.js')], {
                skipUnmatched: false,
                cwd: process.cwd(),
            });
            await ctx.write('.prettierrc', '{ "useTabs": true }');
            await prettier.formatPrettierFiles([ctx.resolve('file.js')], {
                skipUnmatched: false,
                cwd: process.cwd(),
            });

            expect(await ctx.read('file.js')).to.equal(formatted.biome);
        });

        withTmpCwd.test('Formats the other files, then rejects, when one fails', async ctx => {
            await ctx.write('first.js', unformatted.js);
            await ctx.write('invalid.js', unformatted.invalid);
            await ctx.write('second.js', unformatted.js);

            const thrown: unknown = await expect(
                createFormatters().prettier.formatPrettierFiles(
                    [ctx.resolve('first.js'), ctx.resolve('invalid.js'), ctx.resolve('second.js')],
                    { skipUnmatched: false, cwd: process.cwd() }
                )
            ).to.be.rejectedWith(AggregateError);

            expect(thrown).to.have.property('message', 'Prettier failed to format files');
            expect(thrown).to.have.property('errors').with.length(1);

            expect(await ctx.read('first.js')).to.equal(formatted.prettier);
            expect(await ctx.read('invalid.js')).to.equal(unformatted.invalid);
            expect(await ctx.read('second.js')).to.equal(formatted.prettier);
        });

        withTmpCwd.test('Rejects a missing file', async ctx => {
            await expect(
                createFormatters().prettier.formatPrettierFiles([ctx.resolve('missing.js')], {
                    skipUnmatched: false,
                    cwd: process.cwd(),
                })
            ).to.be.rejectedWith(AggregateError);
        });

        withTmpCwd.test('Rejects a file without an inferable parser', async ctx => {
            await ctx.write('file.unknown', unformatted.js);

            await expect(
                createFormatters().prettier.formatPrettierFiles([ctx.resolve('file.unknown')], {
                    skipUnmatched: false,
                    cwd: process.cwd(),
                })
            ).to.be.rejectedWith(AggregateError);
        });

        withTmpCwd.test('Rejects a symbolic link, as the CLI does', async ctx => {
            await ctx.write('file.js', unformatted.js);
            await symlink(ctx.resolve('file.js'), ctx.resolve('link.js'));

            const thrown: unknown = await expect(
                createFormatters().prettier.formatPrettierFiles([ctx.resolve('link.js')], {
                    skipUnmatched: false,
                    cwd: process.cwd(),
                })
            ).to.be.rejectedWith(AggregateError);

            expect(thrown)
                .to.have.nested.property('errors[0].message')
                .that.equals(`Not a regular file: ${ctx.resolve('link.js')}`);
            expect(await ctx.read('file.js')).to.equal(unformatted.js);
        });

        withTmpCwd.test('Leaves a formatted file untouched', async ctx => {
            await ctx.write('file.js', formatted.prettier);
            const past = new Date('2000-01-01T00:00:00Z');
            await utimes(ctx.resolve('file.js'), past, past);

            await createFormatters().prettier.formatPrettierFiles([ctx.resolve('file.js')], {
                skipUnmatched: false,
                cwd: process.cwd(),
            });

            const { mtime } = await stat(ctx.resolve('file.js'));
            expect(mtime).to.deep.equal(past);
        });

        for (const directory of ['.git', '.sl', '.svn', '.hg', '.jj', 'node_modules']) {
            withTmpCwd.test(`Skips files in ${directory}, as the CLI does`, async ctx => {
                await ctx.write(`${directory}/file.js`, unformatted.js);
                await ctx.write('file.js', unformatted.js);

                await createFormatters().prettier.formatPrettierFiles(
                    [ctx.resolve(`${directory}/file.js`), ctx.resolve('file.js')],
                    { skipUnmatched: false, cwd: process.cwd() }
                );

                expect(await ctx.read(`${directory}/file.js`)).to.equal(unformatted.js);
                expect(await ctx.read('file.js')).to.equal(formatted.prettier);
            });

            withTmpCwd.test(
                `Rejects when every file is in ${directory}, as the CLI does`,
                async ctx => {
                    await ctx.write(`${directory}/file.js`, unformatted.js);

                    const thrown: unknown = await expect(
                        createFormatters().prettier.formatPrettierFiles(
                            [ctx.resolve(`${directory}/file.js`)],
                            { skipUnmatched: false, cwd: process.cwd() }
                        )
                    ).to.be.rejectedWith(Error);

                    expect(thrown).to.have.property(
                        'message',
                        'Every file is in a directory Prettier skips'
                    );

                    expect(await ctx.read(`${directory}/file.js`)).to.equal(unformatted.js);
                }
            );
        }

        withTmpCwd.test('Skips missing and unsupported files with skipUnmatched', async ctx => {
            await ctx.write('file.unknown', unformatted.js);
            await ctx.write('file.js', unformatted.js);

            await createFormatters().prettier.formatPrettierFiles(
                [ctx.resolve('missing.js'), ctx.resolve('file.unknown'), ctx.resolve('file.js')],
                { skipUnmatched: true, cwd: process.cwd() }
            );

            expect(await ctx.read('file.unknown')).to.equal(unformatted.js);
            expect(await ctx.read('file.js')).to.equal(formatted.prettier);
        });

        withTmpCwd.test('Still rejects a syntax error with skipUnmatched', async ctx => {
            await ctx.write('invalid.js', unformatted.invalid);

            await expect(
                createFormatters().prettier.formatPrettierFiles([ctx.resolve('invalid.js')], {
                    skipUnmatched: true,
                    cwd: process.cwd(),
                })
            ).to.be.rejectedWith(AggregateError);
        });

        withTmpCwd.test(
            'Resolves when every file is in node_modules with skipUnmatched',
            async ctx => {
                await ctx.write('node_modules/file.js', unformatted.js);

                await createFormatters().prettier.formatPrettierFiles(
                    [ctx.resolve('node_modules/file.js')],
                    { skipUnmatched: true, cwd: process.cwd() }
                );

                expect(await ctx.read('node_modules/file.js')).to.equal(unformatted.js);
            }
        );

        withTmpCwd.test('Resolves relative paths from the working directory', async ctx => {
            await ctx.write('file.js', unformatted.js);

            await createFormatters().prettier.formatPrettierFiles(['file.js', './file.js'], {
                skipUnmatched: false,
                cwd: process.cwd(),
            });

            expect(await ctx.read('file.js')).to.equal(formatted.prettier);
        });
    });

    suite('formatPrettierText', () => {
        withTmpCwd.test('Rejects a path without an inferable parser', async ctx => {
            await expect(
                createFormatters().prettier.formatPrettierText(
                    unformatted.js,
                    ctx.resolve('file.unknown'),
                    process.cwd()
                )
            ).to.be.rejectedWith(Error);
        });

        withTmpCwd.test('Keeps a byte order mark and CRLF line endings', async ctx => {
            await ctx.write('.prettierrc', '{ "endOfLine": "auto" }');

            expect(
                await createFormatters().prettier.formatPrettierText(
                    `\u{FEFF}${unformatted.js.replaceAll('\n', '\r\n')}`,
                    ctx.resolve('file.js'),
                    process.cwd()
                )
            ).to.equal(`\u{FEFF}${formatted.prettier.replaceAll('\n', '\r\n')}`);
        });
    });
});
