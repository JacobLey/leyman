import type { Context } from 'mocha';
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import Os from 'node:os';
import Path from 'node:path';
import { stub, verifyAndRestore } from 'sinon';
import { expect } from '@leyman/expect';
import { afterEach, beforeEach, suite } from 'mocha-chain';
import lifecycle from '#internal/executors/lifecycle/index.js';
import { NxLifecycleCheckError, NxLifecycleError } from '#internal/lifecycle/errors.js';

const stages = {
    build: {
        hooks: ['run'],
    },
};
const bindings = {
    compile: 'build:run',
};

const writeJson = async (path: string, data: unknown): Promise<void> => {
    await mkdir(Path.dirname(path), { recursive: true });
    await writeFile(path, JSON.stringify(data));
};

const readJson = async (path: string): Promise<unknown> =>
    JSON.parse(await readFile(path, 'utf8')) as unknown;

suite('lifecycle executor', () => {
    const withWorkspace = beforeEach(async function (this: Context) {
        // Formatting written files runs the real formatter
        this.timeout(10_000);

        const root = await mkdtemp(Path.join(Os.tmpdir(), 'nx-lifecycle-executor-'));
        const nxJsonPath = Path.join(root, 'nx.json');
        const projectJsonPath = Path.join(root, 'packages/a/project.json');

        await writeJson(nxJsonPath, {});
        await writeJson(projectJsonPath, {
            name: 'a',
            targets: { compile: {} },
        });

        const context = {
            root,
            projectsConfigurations: {
                version: 2,
                projects: {
                    a: { name: 'a', root: 'packages/a', targets: { compile: {} } },
                },
            },
        };

        return {
            root,
            nxJsonPath,
            projectJsonPath,
            context,
            // Console output is part of the contract, and keeps test output clean
            info: stub(console, 'info'),
        };
    });

    withWorkspace.afterEach(async ({ root }) => {
        await rm(root, { recursive: true, force: true });
    });

    afterEach(() => {
        verifyAndRestore();
    });

    suite('Options provided directly', () => {
        withWorkspace.test('Writes lifecycle targets', async function (this: Context, ctx) {
            this.timeout(10_000);

            expect(await lifecycle({ stages, bindings, check: false }, ctx.context)).to.deep.equal({
                success: true,
            });

            expect(await readJson(ctx.nxJsonPath)).to.have.deep.nested.property(
                'targetDefaults.compile.dependsOn',
                ['build:_']
            );
            expect(await readJson(ctx.projectJsonPath))
                .to.have.property('targets')
                .that.has.keys('compile', 'build:_', 'build:run', 'build');
            expect(ctx.info.calledWith(`Updating ${ctx.projectJsonPath}`)).to.equal(true);
        });

        withWorkspace.test(
            'Formats with the workspace root config',
            async function (this: Context, ctx) {
                this.timeout(10_000);
                // The process runs elsewhere, so a config found from its working directory would not indent by 3
                await writeFile(
                    Path.join(ctx.root, 'biome.json'),
                    JSON.stringify({ formatter: { indentStyle: 'space', indentWidth: 3 } })
                );

                await lifecycle({ stages, bindings, check: false }, ctx.context);

                expect(await readFile(ctx.nxJsonPath, 'utf8')).to.match(
                    /^\{\n {3}"targetDefaults"/v
                );
            }
        );

        withWorkspace.test(
            'Leaves up to date files untouched',
            async function (this: Context, ctx) {
                this.timeout(10_000);

                await lifecycle({ stages, bindings, check: false }, ctx.context);
                const before = await stat(ctx.projectJsonPath);

                await lifecycle({ stages, bindings, check: false }, ctx.context);

                const after = await stat(ctx.projectJsonPath);
                expect(after.mtimeMs).to.equal(before.mtimeMs);
            }
        );

        withWorkspace.test(
            'Defaults pass when files are up to date',
            async function (this: Context, ctx) {
                this.timeout(10_000);

                await lifecycle({ stages, bindings, check: false }, ctx.context);

                expect(await lifecycle({ stages, bindings }, ctx.context)).to.deep.equal({
                    success: true,
                });
            }
        );

        withWorkspace.test('Dry run does not write files', async ctx => {
            const before = await readFile(ctx.projectJsonPath, 'utf8');

            await lifecycle({ stages, bindings, check: false, dryRun: true }, ctx.context);

            expect(await readFile(ctx.projectJsonPath, 'utf8')).to.equal(before);
        });

        withWorkspace.test('Previews a dry run by default, without failing', async ctx => {
            expect(await lifecycle({ stages, bindings, dryRun: true }, ctx.context)).to.deep.equal({
                success: true,
            });
            expect(ctx.info.calledWith(`Updating ${ctx.projectJsonPath}`)).to.equal(true);
        });

        withWorkspace.test('Fails a dry run that is asked to check', async ctx => {
            await expect(
                lifecycle({ stages, bindings, check: true, dryRun: true }, ctx.context)
            ).to.be.rejectedWith(NxLifecycleCheckError);
        });

        for (const options of [{}, { check: true }]) {
            withWorkspace.test(
                `Fails with ${JSON.stringify(options)} when files are out of date`,
                async ctx => {
                    const before = await readFile(ctx.projectJsonPath, 'utf8');

                    await expect(
                        lifecycle({ stages, bindings, ...options }, ctx.context)
                    ).to.be.rejectedWith(
                        NxLifecycleCheckError,
                        [
                            'These files are out of date with the lifecycle config:',
                            `  ${ctx.nxJsonPath}`,
                            `  ${ctx.projectJsonPath}`,
                            'To update them, run the same target with --no-check',
                        ].join('\n')
                    );

                    expect(await readFile(ctx.projectJsonPath, 'utf8')).to.equal(before);
                }
            );
        }

        for (const options of [{ check: true }, { check: false }]) {
            withWorkspace.test(
                `Refuses unsafeCheckInCi with ${JSON.stringify(options)}`,
                async ctx => {
                    await expect(
                        lifecycle(
                            { stages, bindings, ...options, unsafeCheckInCi: true },
                            ctx.context
                        )
                    ).to.be.rejectedWith(
                        NxLifecycleError,
                        'unsafeCheckInCi does not apply with check'
                    );
                }
            );
        }

        withWorkspace.test('Refuses bindings no project uses, unless allowed', async ctx => {
            const config = {
                stages,
                bindings: { ...bindings, typo: 'build:run' },
                check: false,
                dryRun: true,
            };

            await expect(lifecycle(config, ctx.context)).to.be.rejectedWith(
                NxLifecycleError,
                'Bound target typo is not defined in any project, so the binding does nothing. Correct or remove it, or set allowUnusedBindings if projects add the target later'
            );
            expect(
                await lifecycle({ ...config, allowUnusedBindings: true }, ctx.context)
            ).to.deep.equal({ success: true });

            await writeJson(Path.join(ctx.root, 'lifecycle.json'), {
                ...config,
                allowUnusedBindings: true,
            });
            expect(await lifecycle({ cwd: ctx.root }, ctx.context)).to.deep.equal({
                success: true,
            });
            await expect(
                lifecycle({ cwd: ctx.root, allowUnusedBindings: false }, ctx.context)
            ).to.be.rejectedWith(NxLifecycleError, 'Bound target typo is not defined');
        });

        withWorkspace.test('Refuses bindings when no project has targets', async ctx => {
            await writeJson(ctx.projectJsonPath, { name: 'a' });
            const context = {
                ...ctx.context,
                projectsConfigurations: {
                    version: 2,
                    projects: { a: { name: 'a', root: 'packages/a' } },
                },
            };

            await expect(
                lifecycle({ stages, bindings, check: false, dryRun: true }, context)
            ).to.be.rejectedWith(NxLifecycleError, 'Bound target compile is not defined');
        });

        withWorkspace.test('Fails on invalid nx.json', async ctx => {
            await writeJson(ctx.nxJsonPath, { targetDefaults: 123 });

            await expect(lifecycle({ stages, bindings, check: false }, ctx.context))
                .to.be.rejectedWith(NxLifecycleError, 'Failed to parse nx.json: ')
                .and.eventually.have.property('cause');
        });

        withWorkspace.test('Validates the targets of project.json', async ctx => {
            const invalid = [
                'echo',
                { executor: 1 },
                { configurations: { __lifecycle: {}, production: {} } },
                { configurations: { __lifecycle: { mode: 'x' } } },
            ];
            for (const compile of invalid) {
                await writeJson(ctx.projectJsonPath, { name: 'a', targets: { compile } });
                await expect(
                    lifecycle({ stages, bindings, check: false, dryRun: true }, ctx.context)
                ).to.be.rejectedWith(NxLifecycleError, `Failed to parse ${ctx.projectJsonPath}: `);
            }

            const valid = [{ production: {} }, {}, { __lifecycle: {} }];
            // Other settings of nx.json are its own
            await writeJson(ctx.nxJsonPath, { namedInputs: {} });
            for (const configurations of valid) {
                await writeJson(ctx.projectJsonPath, {
                    name: 'a',
                    targets: { compile: { configurations } },
                });
                expect(
                    await lifecycle({ stages, bindings, check: false, dryRun: true }, ctx.context)
                ).to.deep.equal({ success: true });
            }
        });

        withWorkspace.test('Passes a check of files up to date', async ctx => {
            await lifecycle({ stages, bindings, check: false }, ctx.context);

            expect(await lifecycle({ stages, bindings, check: true }, ctx.context)).to.deep.equal({
                success: true,
            });
        });

        withWorkspace.test('Fails on invalid project.json', async ctx => {
            await writeJson(ctx.projectJsonPath, { targets: 123 });

            await expect(lifecycle({ stages, bindings, check: false }, ctx.context))
                .to.be.rejectedWith(NxLifecycleError, `Failed to parse ${ctx.projectJsonPath}: `)
                .and.eventually.have.property('cause');
        });

        withWorkspace.test('Fails on a target with the name of a lifecycle target', async ctx => {
            await writeJson(ctx.projectJsonPath, {
                name: 'a',
                targets: { compile: {}, build: { command: 'echo' } },
            });

            await expect(lifecycle({ stages, bindings, check: false }, ctx.context))
                .to.be.rejectedWith(
                    NxLifecycleError,
                    'Overlap in lifecycle hook and project.json target: build'
                )
                .and.eventually.have.property('cause');
        });

        withWorkspace.test('Fails on project.json that is not JSON', async ctx => {
            await writeFile(ctx.projectJsonPath, '{');

            await expect(
                lifecycle({ stages, bindings, check: false }, ctx.context)
            ).to.be.rejectedWith(Error, `Failed to parse ${ctx.projectJsonPath}`);
        });

        withWorkspace.test('Skips projects without a project.json', async ctx => {
            const context = {
                ...ctx.context,
                projectsConfigurations: {
                    version: 2,
                    projects: {
                        ...ctx.context.projectsConfigurations.projects,
                        b: { name: 'b', root: 'packages/b' },
                    },
                },
            };

            // Dry run, so the formatter doesn't run
            expect(
                await lifecycle({ stages, bindings, check: false, dryRun: true }, context)
            ).to.deep.equal({ success: true });
            expect(ctx.info.calledWith(`Updating ${ctx.projectJsonPath}`)).to.equal(true);
            await expect(stat(Path.join(ctx.root, 'packages/b/project.json'))).to.be.rejectedWith(
                Error,
                'ENOENT'
            );
        });

        withWorkspace.test('Fails when a project.json cannot be read', async ctx => {
            await rm(ctx.projectJsonPath);
            await mkdir(ctx.projectJsonPath);

            await expect(lifecycle({ stages, bindings, check: false }, ctx.context))
                .to.be.rejectedWith(
                    NxLifecycleError,
                    `${ctx.projectJsonPath} is not a readable file: EISDIR`
                )
                .and.eventually.have.property('cause');
        });
    });

    suite('Options loaded from config file', () => {
        withWorkspace.test('Defaults to lifecycle.json', async function (this: Context, ctx) {
            this.timeout(10_000);

            await writeJson(Path.join(ctx.root, 'lifecycle.json'), { stages, bindings });

            await lifecycle({ cwd: ctx.root, check: false }, ctx.context);

            expect(await readJson(ctx.projectJsonPath))
                .to.have.property('targets')
                .that.has.keys('compile', 'build:_', 'build:run', 'build');
        });

        withWorkspace.test('Options override config file', async ctx => {
            await writeJson(Path.join(ctx.root, 'custom.json'), {
                stages,
                bindings,
                check: true,
            });

            await lifecycle(
                { cwd: ctx.root, configFile: 'custom.json', check: false, dryRun: true },
                ctx.context
            );
        });

        for (const [file, options] of [
            [{ check: false }, { check: true }],
            [{ unsafeCheckInCi: true }, { check: true }],
            [{ unsafeCheckInCi: true }, { unsafeCheckInCi: false }],
        ] as const) {
            withWorkspace.test(
                `Checks with ${JSON.stringify(options)} over ${JSON.stringify(file)} in the file`,
                async ctx => {
                    const config = { stages, bindings, ...file };
                    await writeJson(Path.join(ctx.root, 'lifecycle.json'), config);

                    await expect(
                        lifecycle({ cwd: ctx.root, ...options }, ctx.context)
                    ).to.be.rejectedWith(NxLifecycleCheckError);
                }
            );
        }

        withWorkspace.test('Takes check: false from the file', async function (this: Context, ctx) {
            this.timeout(10_000);
            const config = { stages, bindings, check: false };
            await writeJson(Path.join(ctx.root, 'lifecycle.json'), config);

            await lifecycle({ cwd: ctx.root }, ctx.context);

            expect(await readFile(ctx.nxJsonPath, 'utf8')).to.include('build:run');
        });

        withWorkspace.test('Refuses unsafeCheckInCi with check in the file', async ctx => {
            const config = { stages, bindings, check: false, unsafeCheckInCi: true };
            await writeJson(Path.join(ctx.root, 'lifecycle.json'), config);

            await expect(lifecycle({ cwd: ctx.root }, ctx.context)).to.be.rejectedWith(
                NxLifecycleError,
                'lifecycle.json is not a valid lifecycle config: unsafeCheckInCi does not apply with check'
            );
        });

        withWorkspace.test('Fails on invalid config', async ctx => {
            await writeJson(Path.join(ctx.root, 'lifecycle.json'), {});

            await expect(lifecycle({ cwd: ctx.root }, ctx.context))
                .to.be.rejectedWith(
                    NxLifecycleError,
                    'lifecycle.json is not a valid lifecycle config: '
                )
                .and.eventually.have.property('cause');
        });

        withWorkspace.test('Fails on a config file that is not JSON', async ctx => {
            await writeFile(Path.join(ctx.root, 'lifecycle.json'), '{');

            await expect(lifecycle({ cwd: ctx.root }, ctx.context))
                .to.be.rejectedWith(
                    NxLifecycleError,
                    'lifecycle.json is not a valid lifecycle config: '
                )
                .and.eventually.have.property('cause');
        });

        withWorkspace.test('Fails on a missing config file', async ctx => {
            await expect(lifecycle({ cwd: ctx.root, configFile: 'missing.json' }, ctx.context))
                .to.be.rejectedWith(
                    NxLifecycleError,
                    `missing.json not found in ${ctx.root}. Create it with your stages and bindings, or set configFile (--config-file) to its path`
                )
                .and.eventually.have.property('cause');
        });

        withWorkspace.test('Fails on a config file that cannot be read', async ctx => {
            await mkdir(Path.join(ctx.root, 'lifecycle.json'));

            await expect(lifecycle({ cwd: ctx.root }, ctx.context))
                .to.be.rejectedWith(
                    NxLifecycleError,
                    `${Path.join(ctx.root, 'lifecycle.json')} is not a readable file: EISDIR`
                )
                .and.eventually.have.property('cause');
        });

        withWorkspace.test('Fails on a missing cwd', async ctx => {
            await expect(lifecycle({ cwd: Path.join(ctx.root, 'missing') }, ctx.context))
                .to.be.rejectedWith(
                    NxLifecycleError,
                    'Set cwd (--cwd) to the directory the config file is in'
                )
                .and.eventually.have.property('name', 'NxLifecycleError');
            await expect(
                lifecycle({ cwd: Path.join(ctx.root, 'missing') }, ctx.context)
            ).to.be.rejected.and.eventually.have.property('cause');
        });
    });
});
