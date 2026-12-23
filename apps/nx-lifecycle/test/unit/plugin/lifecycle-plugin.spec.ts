import type { CreateDependenciesContext, ProjectConfiguration } from '@nx/devkit';
import type { LifecyclePluginOptions } from 'nx-lifecycle/plugin';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import Os from 'node:os';
import Path from 'node:path';
import { AggregateCreateNodesError } from '@nx/devkit';
import { expect } from '@leyman/expect';
import { beforeEach, suite, test } from 'mocha-chain';
import { createDependencies, createNodes as lifecycleNodes } from 'nx-lifecycle/plugin';

const [, createNodes] = lifecycleNodes;

suite('LifecyclePlugin', () => {
    const options = {
        stages: {
            build: {
                hooks: ['run'],
                dependsOn: ['^build'],
            },
            lint: {},
        },
        bindings: {
            tsc: 'build:run',
            eslint: 'lint',
        },
    } satisfies LifecyclePluginOptions;

    const withWorkspace = beforeEach(async () => {
        const workspaceRoot = await mkdtemp(Path.join(Os.tmpdir(), 'nx-lifecycle-plugin-'));

        return {
            workspaceRoot,
            context: { nxJsonConfiguration: {}, workspaceRoot },
            writeProjectJson: async (path: string, data: unknown): Promise<void> => {
                await mkdir(Path.dirname(Path.join(workspaceRoot, path)), { recursive: true });
                await writeFile(Path.join(workspaceRoot, path), JSON.stringify(data));
            },
        };
    });

    withWorkspace.afterEach(async ({ workspaceRoot }) => {
        await rm(workspaceRoot, { recursive: true, force: true });
    });

    suite('createNodes', () => {
        withWorkspace.test('Infers lifecycle targets and wires declared bindings', async ctx => {
            await Promise.all([
                ctx.writeProjectJson('project.json', { targets: { tsc: {}, other: {} } }),
                ctx.writeProjectJson('packages/foo/project.json', {
                    targets: { eslint: { dependsOn: ['other'] } },
                }),
                ctx.writeProjectJson('packages/bar/project.json', {}),
            ]);

            expect(
                await createNodes(
                    ['project.json', 'packages/foo/project.json', 'packages/bar/project.json'],
                    options,
                    ctx.context
                )
            ).to.deep.equal([
                [
                    'project.json',
                    {
                        projects: {
                            '.': {
                                targets: {
                                    'build:_': {
                                        executor: 'nx:noop',
                                        outputs: [],
                                        dependsOn: ['^build'],
                                        metadata: {
                                            description:
                                                'Start of the build stage. Waits for the dependencies of the stage',
                                        },
                                    },
                                    'build:run': {
                                        executor: 'nx:noop',
                                        outputs: [],
                                        dependsOn: ['build:_', 'tsc'],
                                        metadata: {
                                            description: 'Runs the targets bound to build:run',
                                        },
                                    },
                                    build: {
                                        executor: 'nx:noop',
                                        outputs: [],
                                        dependsOn: ['build:run'],
                                        metadata: { description: 'Runs the build stage' },
                                    },
                                    'lint:_': {
                                        executor: 'nx:noop',
                                        outputs: [],
                                        dependsOn: [],
                                        metadata: {
                                            description:
                                                'Start of the lint stage. Waits for the dependencies of the stage',
                                        },
                                    },
                                    lint: {
                                        executor: 'nx:noop',
                                        outputs: [],
                                        dependsOn: ['lint:_'],
                                        metadata: { description: 'Runs the lint stage' },
                                    },
                                    tsc: {
                                        dependsOn: ['build:_'],
                                    },
                                },
                            },
                        },
                    },
                ],
                [
                    'packages/foo/project.json',
                    {
                        projects: {
                            'packages/foo': {
                                targets: {
                                    'build:_': {
                                        executor: 'nx:noop',
                                        outputs: [],
                                        dependsOn: ['^build'],
                                        metadata: {
                                            description:
                                                'Start of the build stage. Waits for the dependencies of the stage',
                                        },
                                    },
                                    'build:run': {
                                        executor: 'nx:noop',
                                        outputs: [],
                                        dependsOn: ['build:_'],
                                        metadata: {
                                            description: 'Runs the targets bound to build:run',
                                        },
                                    },
                                    build: {
                                        executor: 'nx:noop',
                                        outputs: [],
                                        dependsOn: ['build:run'],
                                        metadata: { description: 'Runs the build stage' },
                                    },
                                    'lint:_': {
                                        executor: 'nx:noop',
                                        outputs: [],
                                        dependsOn: [],
                                        metadata: {
                                            description:
                                                'Start of the lint stage. Waits for the dependencies of the stage',
                                        },
                                    },
                                    lint: {
                                        executor: 'nx:noop',
                                        outputs: [],
                                        dependsOn: ['lint:_', 'eslint'],
                                        metadata: { description: 'Runs the lint stage' },
                                    },
                                    eslint: {
                                        dependsOn: ['lint:_'],
                                    },
                                },
                            },
                        },
                    },
                ],
                [
                    'packages/bar/project.json',
                    {
                        projects: {
                            'packages/bar': {
                                targets: {
                                    'build:_': {
                                        executor: 'nx:noop',
                                        outputs: [],
                                        dependsOn: ['^build'],
                                        metadata: {
                                            description:
                                                'Start of the build stage. Waits for the dependencies of the stage',
                                        },
                                    },
                                    'build:run': {
                                        executor: 'nx:noop',
                                        outputs: [],
                                        dependsOn: ['build:_'],
                                        metadata: {
                                            description: 'Runs the targets bound to build:run',
                                        },
                                    },
                                    build: {
                                        executor: 'nx:noop',
                                        outputs: [],
                                        dependsOn: ['build:run'],
                                        metadata: { description: 'Runs the build stage' },
                                    },
                                    'lint:_': {
                                        executor: 'nx:noop',
                                        outputs: [],
                                        dependsOn: [],
                                        metadata: {
                                            description:
                                                'Start of the lint stage. Waits for the dependencies of the stage',
                                        },
                                    },
                                    lint: {
                                        executor: 'nx:noop',
                                        outputs: [],
                                        dependsOn: ['lint:_'],
                                        metadata: { description: 'Runs the lint stage' },
                                    },
                                },
                            },
                        },
                    },
                ],
            ]);
        });

        withWorkspace.test('Copies object dependencies of a stage', async ctx => {
            await ctx.writeProjectJson('project.json', {});

            const [[, result] = []] = await createNodes(
                ['project.json'],
                {
                    stages: {
                        e2e: {
                            dependsOn: [{ target: 'build', projects: ['server'] }],
                        },
                    },
                    bindings: {},
                },
                ctx.context
            );

            expect(result?.projects?.['.']?.targets?.['e2e:_']?.dependsOn).to.deep.equal([
                { target: 'build', projects: ['server'] },
            ]);
        });

        withWorkspace.test('Fails on invalid options', async ctx => {
            await expect(
                createNodes(
                    ['project.json'],
                    {
                        stages: { build: { hooks: 'run' } },
                        bindings: {},
                    } as unknown as LifecyclePluginOptions,
                    ctx.context
                )
            )
                .to.be.rejectedWith(
                    Error,
                    [
                        'Invalid nx-lifecycle plugin options in nx.json:',
                        '- options/stages/build/hooks must be array',
                    ].join('\n')
                )
                .and.eventually.have.property('cause');
        });

        withWorkspace.test('Fails on inconsistent stages', async ctx => {
            await expect(
                createNodes(
                    ['project.json'],
                    {
                        stages: {
                            build: { hooks: ['run'] },
                            test: { dependsOn: ['build:run'] },
                        },
                        bindings: {},
                    },
                    ctx.context
                )
            ).to.be.rejectedWith(
                Error,
                'Lifecycle stage test cannot depend on build:run, which is internal to stage build. Depend on build instead'
            );
        });

        withWorkspace.test('Fails on invalid project.json', async ctx => {
            await ctx.writeProjectJson('project.json', { targets: 123 });

            const thrown: unknown = await expect(
                createNodes(['project.json'], options, ctx.context)
            ).to.be.rejectedWith(AggregateCreateNodesError);
            expect(thrown)
                .to.have.property('errors')
                .that.has.deep.nested.property('[0][0]', 'project.json');
        });
    });

    suite('createDependencies', () => {
        const wiredProject = {
            root: 'packages/foo',
            targets: {
                'build:_': {
                    executor: 'nx:noop',
                    outputs: [],
                    dependsOn: [{ target: 'build', dependencies: true }],
                },
                'build:run': { executor: 'nx:noop', dependsOn: ['build:_', { target: 'tsc' }] },
                build: { executor: 'nx:noop', dependsOn: ['build:run'] },
                'lint:_': { executor: 'nx:noop' },
                lint: { executor: 'nx:noop', dependsOn: ['lint:_', 'eslint'] },
                tsc: { executor: 'nx:run-commands', dependsOn: [{ target: 'build:_' }] },
                eslint: { executor: 'nx:run-commands', dependsOn: ['other', 'lint:_'] },
                other: {},
            },
        } satisfies ProjectConfiguration;

        const contextFor = (
            projects: Record<string, Partial<ProjectConfiguration>>
        ): CreateDependenciesContext =>
            ({
                projects: Object.fromEntries(
                    Object.entries(projects).map(([name, project]) => [
                        name,
                        { ...wiredProject, ...project, name },
                    ])
                ),
            }) as unknown as CreateDependenciesContext;

        test('Accepts wired targets', () => {
            expect(createDependencies(options, contextFor({ foo: {}, bar: {} }))).to.deep.equal([]);
        });

        test('Refuses bindings no project uses, unless allowed', () => {
            const targets = Object.fromEntries(
                Object.entries(wiredProject.targets).filter(([targetName]) => targetName !== 'tsc')
            );
            expect(() => createDependencies(options, contextFor({ foo: { targets } }))).to.throw(
                Error,
                [
                    'nx-lifecycle targets are not wired as configured:',
                    '- Bound target tsc is not defined in any project, so the binding does nothing. Correct or remove it, or set allowUnusedBindings if projects add the target later',
                ].join('\n')
            );

            // Neither is defined, as the only project has no targets
            const withoutTargets = {
                projects: { foo: { root: 'foo' } },
            } as unknown as CreateDependenciesContext;
            expect(() => createDependencies(options, withoutTargets)).to.throw(
                Error,
                [
                    'nx-lifecycle targets are not wired as configured:',
                    '- Bound target tsc is not defined in any project, so the binding does nothing. Correct or remove it, or set allowUnusedBindings if projects add the target later',
                    '- Bound target eslint is not defined in any project, so the binding does nothing. Correct or remove it, or set allowUnusedBindings if projects add the target later',
                ].join('\n')
            );
            expect(
                createDependencies({ ...options, allowUnusedBindings: true }, withoutTargets)
            ).to.deep.equal([]);
        });

        for (const removed of [{ warnUnusedBindings: true }, { warnUnusedBindings: false }]) {
            test(`Says what replaces ${JSON.stringify(removed)}`, () => {
                expect(() =>
                    createDependencies({ ...options, ...removed }, contextFor({ foo: {} }))
                ).to.throw(
                    Error,
                    '- options/warnUnusedBindings is gone, as a binding no project uses is an error. Remove it, or accept them with "allowUnusedBindings": true'
                );
            });
        }

        test('Refuses a stage that waits for nothing', () => {
            const project = {
                targets: {
                    'build:_': {
                        executor: 'nx:noop',
                        dependsOn: ['^biuld', { target: 'codgen', projects: ['foo'] }],
                    },
                    build: { executor: 'nx:noop', dependsOn: ['build:_'] },
                },
            };
            expect(() =>
                createDependencies(
                    {
                        stages: {
                            build: {
                                dependsOn: ['^biuld', { target: 'codgen', projects: ['foo'] }],
                            },
                        },
                        bindings: {},
                    },
                    contextFor({ foo: project })
                )
            ).to.throw(
                Error,
                [
                    'nx-lifecycle targets are not wired as configured:',
                    '- Stage build depends on ^biuld, which is not a stage, or a target of any project, so Nx would run nothing for it. Correct the name, or remove it from the dependsOn of the stage',
                    '- Stage build depends on codgen, which is not a stage, or a target of any project, so Nx would run nothing for it. Correct the name, or remove it from the dependsOn of the stage',
                ].join('\n')
            );
        });

        test('Accepts every way to name a dependency of a stage', () => {
            // A stage, another target, one of a single project, and a pattern
            const dependsOn = ['^build', 'gen:types', 'foo:gen:types', 'compile-*'];
            const added = createDependencies(
                { stages: { build: { dependsOn } }, bindings: {} },
                contextFor({
                    foo: {
                        targets: {
                            'build:_': { executor: 'nx:noop', dependsOn },
                            build: { executor: 'nx:noop', dependsOn: ['build:_'] },
                            'gen:types': {},
                        },
                    },
                })
            );
            expect(added).to.deep.equal([]);
        });

        test('Fails on invalid options', () => {
            expect(() => createDependencies(undefined, contextFor({}))).to.throw(
                Error,
                'Invalid nx-lifecycle plugin options in nx.json'
            );
            expect(() =>
                createDependencies(
                    { stages: {} } as unknown as LifecyclePluginOptions,
                    contextFor({})
                )
            ).to.throw(Error, "- options must have required property 'bindings'");
            expect(() =>
                createDependencies(
                    { bindings: {} } as unknown as LifecyclePluginOptions,
                    contextFor({})
                )
            ).to.throw(Error, "- options must have required property 'stages'");
            expect(() =>
                createDependencies(
                    { ...options, extra: true } as unknown as LifecyclePluginOptions,
                    contextFor({})
                )
            ).to.throw(Error, '- options must NOT have additional properties: extra');
            expect(() =>
                createDependencies(
                    {
                        stages: { build: { dependOn: ['^build'] } },
                        bindings: {},
                    } as unknown as LifecyclePluginOptions,
                    contextFor({})
                )
            ).to.throw(
                Error,
                '- options/stages/build must NOT have additional properties: dependOn'
            );
        });

        suite('Fails on unwired targets', () => {
            test('Lifecycle target overridden', () => {
                expect(() =>
                    createDependencies(
                        options,
                        contextFor({
                            foo: {
                                targets: {
                                    ...wiredProject.targets,
                                    'build:_': { executor: 'nx:noop', dependsOn: [] },
                                    lint: { executor: 'nx:run-commands', dependsOn: ['lint:_'] },
                                },
                            },
                        })
                    )
                ).to.throw(
                    Error,
                    [
                        'nx-lifecycle targets are not wired as configured:',
                        '- build:_ is inferred by nx-lifecycle, but project.json or nx.json targetDefaults override it. Remove it from there',
                        '  Projects: foo',
                        '- lint is inferred by nx-lifecycle, but project.json or nx.json targetDefaults override it. Remove it from there',
                        '  Projects: foo',
                    ].join('\n')
                );
            });

            test('Bound target in project without lifecycle targets', () => {
                expect(() =>
                    createDependencies(
                        options,
                        contextFor({
                            foo: {},
                            bar: { targets: { tsc: {} } },
                        })
                    )
                ).to.throw(
                    Error,
                    [
                        'nx-lifecycle targets are not wired as configured:',
                        '- tsc is bound to build:run, but nx-lifecycle only adds lifecycle targets to projects with a project.json. Add one',
                        '  Projects: bar',
                    ].join('\n')
                );
            });

            test('Bound target not declared in project.json', () => {
                expect(() =>
                    createDependencies(
                        options,
                        contextFor({
                            foo: {
                                targets: {
                                    ...wiredProject.targets,
                                    'build:run': { executor: 'nx:noop', dependsOn: ['build:_'] },
                                },
                            },
                        })
                    )
                ).to.throw(
                    Error,
                    [
                        'nx-lifecycle targets are not wired as configured:',
                        '- tsc is bound to build:run, but is not declared in project.json. Declare it there so nx-lifecycle can wire it',
                        '  Projects: foo',
                    ].join('\n')
                );
            });

            test('Bound target dependsOn replaced, once for all projects', () => {
                const targets = {
                    ...wiredProject.targets,
                    tsc: { executor: 'nx:run-commands', dependsOn: ['^build'] },
                    eslint: { executor: 'nx:run-commands' },
                };

                expect(() =>
                    createDependencies(
                        options,
                        contextFor({ foo: { targets }, bar: { targets }, baz: {} })
                    )
                ).to.throw(
                    Error,
                    [
                        'nx-lifecycle targets are not wired as configured:',
                        '- tsc is bound to build:run, so it must depend on build:_. A dependsOn in project.json or nx.json targetDefaults replaces the inferred one, so add "build:_" to it',
                        '  Projects: foo, bar',
                        '- eslint is bound to lint, so it must depend on lint:_. A dependsOn in project.json or nx.json targetDefaults replaces the inferred one, so add "lint:_" to it',
                        '  Projects: foo, bar',
                    ].join('\n')
                );
            });
        });
    });
});
