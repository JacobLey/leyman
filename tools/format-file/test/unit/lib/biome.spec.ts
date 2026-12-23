import type { Suite } from 'mocha';
import { expect } from '@leyman/expect';
import { beforeEach, suite } from 'mocha-chain';
import {
    createFormatters,
    createTmpCwd,
    formatted,
    unformatted,
    writeBiomeFailingOnMissingFiles,
    writeFakeBiome,
    writeRecordingBiome,
} from '#test/unit/helpers.js';

suite('Biome', function (this: Suite) {
    // Each test runs the real formatter's process: tens of milliseconds alone, but a full CI run shares a small runner
    this.timeout(10_000);

    const withTmpCwd = beforeEach(createTmpCwd);
    withTmpCwd.afterEach(async ctx => {
        await ctx.restore();
    });

    suite('canUseBiome', () => {
        withTmpCwd.test('Not installed', async () => {
            expect(
                await createFormatters({ biome: false }).biome.canUseBiome(process.cwd())
            ).to.equal(0);
        });

        withTmpCwd.test('Installed without config', async () => {
            expect(await createFormatters().biome.canUseBiome(process.cwd())).to.equal(1);
        });

        for (const config of ['biome.json', 'biome.jsonc', '.biome.json', '.biome.jsonc']) {
            withTmpCwd.test(`Configured with ${config}`, async ctx => {
                await ctx.write(config, '{}');

                expect(await createFormatters().biome.canUseBiome(process.cwd())).to.equal(2);
            });
        }

        withTmpCwd.test('Configured in cwd, not the process working directory', async ctx => {
            await ctx.write('project/biome.json', '{}');

            expect(await createFormatters().biome.canUseBiome(ctx.resolve('project'))).to.equal(2);
        });

        withTmpCwd.test('Configured in parent directory', async ctx => {
            await ctx.write('biome.json', '{}');
            await ctx.write('nested/file.js', '');
            process.chdir(ctx.resolve('nested'));

            expect(await createFormatters().biome.canUseBiome(process.cwd())).to.equal(2);
        });
    });

    suite('Formats files that version control ignores', () => {
        const withIgnored = withTmpCwd.beforeEach(async ctx => {
            await ctx.write(
                'biome.json',
                JSON.stringify({ vcs: { enabled: true, clientKind: 'git', useIgnoreFile: true } })
            );
            await ctx.write('.gitignore', 'ignored/\n');
            await ctx.write('ignored/file.js', unformatted.js);
        });

        withIgnored.test('formatBiomeFiles', async ctx => {
            await createFormatters().biome.formatBiomeFiles([ctx.resolve('ignored/file.js')], {
                skipUnmatched: false,
                cwd: process.cwd(),
            });

            expect(await ctx.read('ignored/file.js')).to.equal(formatted.biome);
        });

        withIgnored.test('formatBiomeText', async ctx => {
            expect(
                await createFormatters().biome.formatBiomeText(
                    unformatted.js,
                    ctx.resolve('ignored/file.js'),
                    process.cwd()
                )
            ).to.equal(formatted.biome);
        });
    });

    suite('formatBiomeText', () => {
        withTmpCwd.test('Returns the text unchanged when formatting is off for it', async ctx => {
            await ctx.write(
                'biome.json',
                JSON.stringify({ json: { formatter: { enabled: false } } })
            );

            expect(
                await createFormatters().biome.formatBiomeText(
                    '{"a":1}',
                    ctx.resolve('file.json'),
                    process.cwd()
                )
            ).to.equal('{"a":1}');
        });

        withTmpCwd.test('Still rejects a syntax error in text it formats', async ctx => {
            await ctx.write(
                'biome.json',
                JSON.stringify({ json: { formatter: { enabled: false } } })
            );

            await expect(
                createFormatters().biome.formatBiomeText(
                    unformatted.invalid,
                    ctx.resolve('file.js'),
                    process.cwd()
                )
            ).to.be.rejectedWith(Error);
        });
    });

    suite('Text left unformatted', () => {
        const notice =
            'The content was not formatted because the formatter is currently disabled.\n';

        withTmpCwd.test('Returns the text Biome echoes with its notice', async ctx => {
            const fakeBiome = await writeFakeBiome(ctx.tmpDir.path, {
                code: 1,
                stderr: `${notice}More detail\n`,
            });

            expect(
                await createFormatters({ biome: fakeBiome }).biome.formatBiomeText(
                    unformatted.js,
                    ctx.resolve('file.js'),
                    process.cwd()
                )
            ).to.equal(unformatted.js);
        });

        for (const [name, answer] of [
            ['With another exit code', { code: 2, stderr: notice }],
            ['With other output', { code: 1, stdout: 'other', stderr: notice }],
            ['With another message', { code: 1, stderr: 'Something else failed\n' }],
        ] as const) {
            withTmpCwd.test(`Rejects any other failure: ${name}`, async ctx => {
                const fakeBiome = await writeFakeBiome(ctx.tmpDir.path, answer);

                await expect(
                    createFormatters({ biome: fakeBiome }).biome.formatBiomeText(
                        unformatted.js,
                        ctx.resolve('file.js'),
                        process.cwd()
                    )
                ).to.be.rejectedWith(Error);
            });
        }
    });

    suite('formatBiomeFiles', () => {
        withTmpCwd.test('Takes a name that starts with a dash as a file', async ctx => {
            await ctx.write('--config-path=x.js', unformatted.js);

            await createFormatters().biome.formatBiomeFiles(['--config-path=x.js'], {
                skipUnmatched: true,
                cwd: ctx.tmpDir.path,
            });
            expect(await ctx.read('--config-path=x.js')).to.equal(formatted.biome);
        });

        withTmpCwd.test('Splits files over command lines that fit', async ctx => {
            const { path, calls } = await writeRecordingBiome(ctx.tmpDir.path);
            const files = Array.from({ length: 500 }, (_, i) => `${'long'.repeat(25)}/${i}.js`);

            await createFormatters({ biome: path }).biome.formatBiomeFiles(files, {
                skipUnmatched: false,
                cwd: ctx.tmpDir.path,
            });

            const batches = await calls();
            expect(batches.flat()).to.deep.equal(files);
            // The limit on Windows
            expect(
                Math.max(...batches.map(batch => batch.join('"" ').length + path.length))
            ).to.be.lessThan(32_000);
        });

        const withIgnored = withTmpCwd.beforeEach(async ctx => {
            await ctx.write(
                'biome.json',
                JSON.stringify({ files: { includes: ['**', '!skip.js'] } })
            );
            await ctx.write('skip.js', unformatted.js);
            await ctx.write('file.js', unformatted.js);
        });

        withIgnored.test('Rejects when every file is ignored', async ctx => {
            await expect(
                createFormatters().biome.formatBiomeFiles([ctx.resolve('skip.js')], {
                    skipUnmatched: false,
                    cwd: process.cwd(),
                })
            ).to.be.rejectedWith(Error);

            expect(await ctx.read('skip.js')).to.equal(unformatted.js);
        });

        withIgnored.test('Skips every ignored file with skipUnmatched', async ctx => {
            await createFormatters().biome.formatBiomeFiles([ctx.resolve('skip.js')], {
                skipUnmatched: true,
                cwd: process.cwd(),
            });

            expect(await ctx.read('skip.js')).to.equal(unformatted.js);
        });

        withIgnored.test('Skips an ignored file with skipUnmatched', async ctx => {
            await createFormatters().biome.formatBiomeFiles(
                [ctx.resolve('skip.js'), ctx.resolve('file.js')],
                { skipUnmatched: true, cwd: process.cwd() }
            );

            expect(await ctx.read('skip.js')).to.equal(unformatted.js);
            expect(await ctx.read('file.js')).to.equal(formatted.biome);
        });

        suite('Missing files', () => {
            const withStrictBiome = withTmpCwd.beforeEach(async ctx => ({
                strictBiome: await writeBiomeFailingOnMissingFiles(ctx.tmpDir.path),
            }));

            withStrictBiome.test('Skips a missing file with skipUnmatched', async ctx => {
                await ctx.write('file.js', unformatted.js);

                await createFormatters({ biome: ctx.strictBiome }).biome.formatBiomeFiles(
                    [ctx.resolve('missing.js'), ctx.resolve('file.js')],
                    { skipUnmatched: true, cwd: process.cwd() }
                );

                expect(await ctx.read('file.js')).to.equal(formatted.biome);
            });

            withStrictBiome.test('Looks for a relative file from cwd', async ctx => {
                await ctx.write('sub/file.js', unformatted.js);
                // In the process's working directory, but not in `cwd`, where Biome resolves it
                await ctx.write('missing.js', unformatted.js);

                await createFormatters({ biome: ctx.strictBiome }).biome.formatBiomeFiles(
                    ['missing.js', 'file.js'],
                    { skipUnmatched: true, cwd: ctx.resolve('sub') }
                );

                expect(await ctx.read('sub/file.js')).to.equal(formatted.biome);
                expect(await ctx.read('missing.js')).to.equal(unformatted.js);
            });

            withStrictBiome.test(
                'Formats nothing when every file is missing with skipUnmatched',
                async ctx => {
                    await ctx.write('other.js', unformatted.js);

                    await createFormatters({ biome: ctx.strictBiome }).biome.formatBiomeFiles(
                        [ctx.resolve('missing.js')],
                        { skipUnmatched: true, cwd: process.cwd() }
                    );

                    expect(await ctx.read('other.js')).to.equal(unformatted.js);
                }
            );

            withStrictBiome.test('Passes on a path that cannot be checked', async ctx => {
                await ctx.write('file.js', unformatted.js);

                await expect(
                    createFormatters({ biome: ctx.strictBiome }).biome.formatBiomeFiles(
                        [ctx.resolve('file.js/child.js')],
                        { skipUnmatched: true, cwd: process.cwd() }
                    )
                ).to.be.rejectedWith(Error);
            });

            withStrictBiome.test('Passes only the files given without skipUnmatched', async ctx => {
                await ctx.write('file.js', unformatted.js);

                await createFormatters({ biome: ctx.strictBiome }).biome.formatBiomeFiles(
                    [ctx.resolve('file.js')],
                    { skipUnmatched: false, cwd: process.cwd() }
                );

                expect(await ctx.read('file.js')).to.equal(formatted.biome);
            });

            withStrictBiome.test('Passes a missing file on without skipUnmatched', async ctx => {
                await expect(
                    createFormatters({ biome: ctx.strictBiome }).biome.formatBiomeFiles(
                        [ctx.resolve('missing.js')],
                        { skipUnmatched: false, cwd: process.cwd() }
                    )
                ).to.be.rejectedWith(Error);
            });
        });

        withTmpCwd.test('Skips an unsupported file with skipUnmatched', async ctx => {
            await ctx.write('file.less', unformatted.less);

            await createFormatters().biome.formatBiomeFiles([ctx.resolve('file.less')], {
                skipUnmatched: true,
                cwd: process.cwd(),
            });

            expect(await ctx.read('file.less')).to.equal(unformatted.less);
        });
    });
});
