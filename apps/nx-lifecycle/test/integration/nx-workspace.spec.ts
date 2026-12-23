import type { Context } from 'mocha';
import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import Os from 'node:os';
import Path from 'node:path';
import { promisify } from 'node:util';
import { expect } from '@leyman/expect';
import { beforeEach, suite } from 'mocha-chain';

const execFileAsync = promisify(execFile);

const packageRoot = Path.join(import.meta.dirname, '../..');
const nxPackageJsonPath = createRequire(import.meta.url).resolve('nx/package.json');
const nxRoot = Path.dirname(nxPackageJsonPath);
const nxPackageJson = JSON.parse(await readFile(nxPackageJsonPath, 'utf8')) as {
    bin: { nx: string };
};
const nxBin = Path.join(nxRoot, nxPackageJson.bin.nx);

// Keeps PATH for shell commands, but isolates from the Nx run executing these tests
const env = {
    ...Object.fromEntries(
        // eslint-disable-next-line n/no-process-env -- A copy of the environment, without the outer run's NX_ variables
        Object.entries(process.env).filter(([key]) => !key.startsWith('NX_'))
    ),
    NX_DAEMON: 'false',
    NX_NO_CLOUD: 'true',
    NX_SKIP_NX_CACHE: 'true',
};

/**
 * Environment of a subprocess, which is CI only when requested.
 * Setting `CI=false` overrides any other CI detection.
 *
 * @param [options] - optional
 * @param [options.ci] - run as CI (default false)
 * @returns environment variables
 */
const envFor = ({ ci = false }: { ci?: boolean } = {}): Record<string, string | undefined> => ({
    ...env,
    CI: String(ci),
});

const runs = [
    ['in CI', { ci: true }],
    ['outside of CI', { ci: false }],
] as const;

const stages = {
    build: {
        hooks: ['run'],
        dependsOn: ['^build'],
    },
};
const bindings = {
    compile: 'build:run',
};

const writeJson = async (path: string, data: unknown): Promise<void> => {
    await mkdir(Path.dirname(path), { recursive: true });
    await writeFile(path, JSON.stringify(data, null, 2));
};

/**
 * Runs Nx in a workspace that installs this package, as a consumer would.
 */
suite('Nx workspace', () => {
    const withWorkspace = beforeEach(async function (this: Context) {
        this.timeout(10_000);

        const root = await mkdtemp(Path.join(Os.tmpdir(), 'nx-lifecycle-'));
        await mkdir(Path.join(root, 'node_modules'));
        await symlink(nxRoot, Path.join(root, 'node_modules/nx'));
        await symlink(packageRoot, Path.join(root, 'node_modules/nx-lifecycle'));
        await writeJson(Path.join(root, 'package.json'), { name: 'workspace', private: true });

        await writeJson(Path.join(root, 'packages/a/project.json'), {
            name: 'a',
            targets: {
                compile: { command: 'echo compiled a' },
            },
        });
        await writeJson(Path.join(root, 'packages/b/project.json'), {
            name: 'b',
            implicitDependencies: ['a'],
            targets: {
                compile: { command: 'echo compiled b' },
            },
        });

        const nx = async (
            args: string[],
            { useCache = false, ...options }: { ci?: boolean; useCache?: boolean } = {}
        ): Promise<string> => {
            const { stdout } = await execFileAsync(process.execPath, [nxBin, ...args], {
                cwd: root,
                env: { ...envFor(options), NX_SKIP_NX_CACHE: String(!useCache) },
            });
            return stdout;
        };

        const lifecycle = async (
            args: string[],
            options?: { ci?: boolean }
        ): Promise<{ stdout: string; stderr: string }> =>
            execFileAsync(process.execPath, [Path.join(packageRoot, 'bin.mjs'), ...args], {
                cwd: root,
                env: envFor(options),
            });

        return { root, nx, lifecycle };
    });

    withWorkspace.afterEach(async ({ root }) => {
        await rm(root, { recursive: true, force: true });
    });

    suite('plugin', () => {
        const withPlugin = withWorkspace.beforeEach(async ({ root }) => {
            await writeJson(Path.join(root, 'nx.json'), {
                plugins: [{ plugin: 'nx-lifecycle/plugin', options: { stages, bindings } }],
            });
        });

        withPlugin.test('Infers lifecycle targets', async function (this: Context, { nx }) {
            this.timeout(60_000);

            const project = JSON.parse(await nx(['show', 'project', 'b', '--json'])) as {
                targets: Record<string, { executor: string; dependsOn?: unknown[] }>;
            };

            expect(project.targets['build:_']).to.include({ executor: 'nx:noop' });
            expect(project.targets['build:_']!.dependsOn).to.deep.equal(['^build']);
            expect(project.targets['build:run']!.dependsOn).to.deep.equal(['build:_', 'compile']);
            expect(project.targets.build!.dependsOn).to.deep.equal(['build:run']);
            expect(project.targets.compile!.dependsOn).to.deep.equal(['build:_']);
        });

        withPlugin.test(
            "Leaves a project's own output out of what its bound targets hash of their dependencies",
            async function (this: Context, { root, nx }) {
                this.timeout(60_000);
                // Nx gives a `build` or `prepare` target without outputs `{projectRoot}/dist`
                await writeJson(Path.join(root, 'nx.json'), {
                    plugins: [
                        {
                            plugin: 'nx-lifecycle/plugin',
                            options: {
                                stages: {
                                    prepare: {},
                                    build: { hooks: ['run'], dependsOn: ['^build', 'prepare'] },
                                },
                                bindings,
                            },
                        },
                    ],
                });
                await writeJson(Path.join(root, 'packages/b/project.json'), {
                    name: 'b',
                    targets: {
                        compile: {
                            command: 'echo compiled >> runs.log',
                            cache: true,
                            inputs: [{ dependentTasksOutputFiles: '**/*.js', transitive: true }],
                            outputs: ['{projectRoot}/dist'],
                        },
                    },
                });
                for (const build of ['first', 'second']) {
                    await writeJson(Path.join(root, 'packages/b/dist/index.js'), { build });
                    await nx(['run', 'b:compile'], { useCache: true });
                }

                // The second run found the result of the first, though the output it left had changed
                expect(await readFile(Path.join(root, 'runs.log'), 'utf8')).to.equal('compiled\n');
            }
        );

        withPlugin.test(
            'Explains the stages of a project',
            async function (this: Context, { lifecycle }) {
                this.timeout(60_000);

                const { stdout } = await lifecycle(['explain', 'b']);

                expect(stdout).to.equal(
                    [
                        'b',
                        '',
                        '1. build',
                        '   after: ^build (a)',
                        '   build:run',
                        '     compile',
                        '',
                    ].join('\n')
                );
            }
        );

        withPlugin.test(
            'Explains the config file asked for, over the options of the plugin',
            async function (this: Context, { root, lifecycle }) {
                this.timeout(60_000);
                await writeJson(Path.join(root, 'draft.json'), {
                    stages: { package: {} },
                    bindings: { compile: 'package' },
                });

                const { stdout } = await lifecycle(['explain', 'b', '--config-file', 'draft.json']);
                // What else a target waits for is as Nx has it, which here is what the plugin gave it
                expect(stdout).to.equal('b\n\n1. package\n   compile (also after: build:_)\n');

                const thrown: unknown = await expect(
                    lifecycle(['explain', 'b', '--config-file', 'missing.json'])
                ).to.be.rejectedWith(Error);
                expect(thrown)
                    .to.have.property('stderr')
                    .that.matches(/^missing\.json not found in /v);
            }
        );

        withPlugin.test('Runs stages in order', async function (this: Context, { nx }) {
            this.timeout(60_000);

            // Outside a terminal, Nx hides the output of successful dependency tasks unless static
            const output = await nx(['run', 'b:build', '--outputStyle=static']);

            expect(output).to.contain('compiled a');
            expect(output).to.contain('compiled b');
            expect(output.indexOf('compiled a')).to.be.lessThan(output.indexOf('compiled b'));
        });

        withPlugin.test(
            'Fails when targetDefaults replace the wiring',
            async function (this: Context, { root, nx }) {
                this.timeout(60_000);

                await writeJson(Path.join(root, 'nx.json'), {
                    plugins: [{ plugin: 'nx-lifecycle/plugin', options: { stages, bindings } }],
                    targetDefaults: {
                        compile: { dependsOn: [] },
                    },
                });

                const thrown = (await expect(
                    nx(['show', 'project', 'b', '--json'])
                ).to.be.rejectedWith(Error)) as { stdout: string; stderr: string };

                // Which of the two depends on the version of Nx
                expect(thrown.stdout + thrown.stderr).to.include(
                    'compile is bound to build:run, so it must depend on build:_. A dependsOn in project.json or nx.json targetDefaults replaces the inferred one, so add "build:_" to it'
                );
            }
        );

        withPlugin.test(
            'Fails on a package.json script with the name of a stage',
            async function (this: Context, { root, nx }) {
                this.timeout(60_000);
                await writeJson(Path.join(root, 'packages/a/package.json'), {
                    name: 'a',
                    scripts: { build: 'echo script' },
                });

                const thrown = (await expect(
                    nx(['show', 'project', 'a', '--json'])
                ).to.be.rejectedWith(Error)) as { stdout: string; stderr: string };

                expect(thrown.stdout + thrown.stderr).to.include(
                    'build is inferred by nx-lifecycle, but a package.json script has the same name, and Nx runs that instead. Rename the script and bind it to a hook'
                );
            }
        );
    });

    suite('executor', () => {
        const withExecutor = withWorkspace.beforeEach(async ({ root }) => {
            await writeJson(Path.join(root, 'nx.json'), {});
            await writeJson(Path.join(root, 'project.json'), {
                name: 'workspace',
                targets: {
                    lifecycle: {
                        executor: 'nx-lifecycle:lifecycle',
                        options: { stages, bindings },
                    },
                },
            });
        });

        withExecutor.test(
            'Writes lifecycle targets with --no-check',
            async function (this: Context, { root, nx }) {
                this.timeout(60_000);

                await nx(['run', 'workspace:lifecycle', '--no-check']);

                const nxJson = JSON.parse(await readFile(Path.join(root, 'nx.json'), 'utf8')) as {
                    targetDefaults: Record<string, { dependsOn?: unknown[] }>;
                };
                expect(nxJson.targetDefaults.compile!.dependsOn).to.deep.equal(['build:_']);
                expect(nxJson.targetDefaults['build:run']!.dependsOn).to.deep.equal([
                    'build:_',
                    'compile',
                ]);

                const projectJson = JSON.parse(
                    await readFile(Path.join(root, 'packages/a/project.json'), 'utf8')
                ) as { targets: Record<string, unknown> };
                expect(projectJson.targets).to.have.keys(
                    'compile',
                    'build:_',
                    'build:run',
                    'build'
                );
            }
        );

        for (const [where, options] of runs) {
            withExecutor.test(
                `Checks by default ${where}`,
                async function (this: Context, { root, nx }) {
                    this.timeout(60_000);

                    const thrown = (await expect(
                        // Other output styles may only print a path to the task's log
                        nx(['run', 'workspace:lifecycle', '--output-style=static'], options)
                    ).to.be.rejectedWith(Error)) as { stdout: string; stderr: string };

                    expect(thrown.stdout + thrown.stderr)
                        .to.include('These files are out of date with the lifecycle config:')
                        .and.include(Path.join(root, 'nx.json'))
                        .and.include('To update them, run the same target with --no-check');
                    expect(await readFile(Path.join(root, 'nx.json'), 'utf8')).to.equal('{}');
                }
            );
        }

        suite('unsafeCheckInCi', () => {
            const withOptIn = withExecutor.beforeEach(async ({ root }) => {
                await writeJson(Path.join(root, 'project.json'), {
                    name: 'workspace',
                    targets: {
                        lifecycle: {
                            executor: 'nx-lifecycle:lifecycle',
                            options: { stages, bindings, unsafeCheckInCi: true },
                        },
                    },
                });
            });

            withOptIn.test('Checks in CI', async function (this: Context, { root, nx }) {
                this.timeout(60_000);

                const thrown = (await expect(
                    nx(['run', 'workspace:lifecycle', '--output-style=static'], { ci: true })
                ).to.be.rejectedWith(Error)) as { stdout: string; stderr: string };

                expect(thrown.stdout + thrown.stderr).to.include(
                    'To update them, run the same target outside of CI'
                );
                expect(await readFile(Path.join(root, 'nx.json'), 'utf8')).to.equal('{}');
            });

            withOptIn.test('Writes outside of CI', async function (this: Context, { root, nx }) {
                this.timeout(60_000);

                await nx(['run', 'workspace:lifecycle']);

                expect(await readFile(Path.join(root, 'nx.json'), 'utf8')).to.include('build:run');
            });
        });
    });

    suite('cli', () => {
        const withConfig = withWorkspace.beforeEach(async ({ root }) => {
            await writeJson(Path.join(root, 'nx.json'), {});
            await writeJson(Path.join(root, 'lifecycle.json'), { stages, bindings });
        });

        withConfig.test(
            'Writes lifecycle targets for the project graph with --write',
            async function (this: Context, { root, lifecycle }) {
                this.timeout(60_000);

                await lifecycle(['--write']);

                const projectJson = JSON.parse(
                    await readFile(Path.join(root, 'packages/b/project.json'), 'utf8')
                ) as { targets: Record<string, unknown> };
                expect(projectJson.targets).to.have.keys(
                    'compile',
                    'build:_',
                    'build:run',
                    'build'
                );
            }
        );

        for (const [where, options] of runs) {
            for (const flags of [[], ['--check'], ['--ci']]) {
                withConfig.test(
                    `Checks with ${flags.join(' ') || 'no flag'} ${where}, and ends with how to write`,
                    async function (this: Context, { root, lifecycle }) {
                        this.timeout(60_000);

                        const thrown: unknown = await expect(
                            lifecycle(flags, options)
                        ).to.be.rejectedWith(Error);

                        // Every stale file, and no stack trace
                        expect(thrown).to.have.property(
                            'stderr',
                            [
                                'These files are out of date with the lifecycle config:',
                                `  ${Path.join(root, 'nx.json')}`,
                                `  ${Path.join(root, 'packages/a/project.json')}`,
                                `  ${Path.join(root, 'packages/b/project.json')}`,
                                'To update them, run the same command with --write',
                                '',
                            ].join('\n')
                        );
                        expect(await readFile(Path.join(root, 'nx.json'), 'utf8')).to.equal('{}');
                    }
                );
            }

            for (const flag of ['--write', '--no-check', '--no-ci']) {
                withConfig.test(
                    `Writes with ${flag} ${where}`,
                    async function (this: Context, { root, lifecycle }) {
                        this.timeout(60_000);

                        await lifecycle([flag], options);

                        expect(await readFile(Path.join(root, 'nx.json'), 'utf8')).to.include(
                            'build:run'
                        );
                    }
                );
            }
        }

        for (const [from, config, flags] of [
            ['--unsafe-check-in-ci', {}, ['--unsafe-check-in-ci']],
            ['unsafeCheckInCi in the config file', { unsafeCheckInCi: true }, []],
        ] as const) {
            withConfig.test(
                `Checks in CI and writes outside of it with ${from}`,
                async function (this: Context, { root, lifecycle }) {
                    this.timeout(60_000);
                    await writeJson(Path.join(root, 'lifecycle.json'), {
                        ...config,
                        stages,
                        bindings,
                    });

                    await expect(lifecycle([...flags], { ci: true })).to.be.rejectedWith(
                        'These files are out of date with the lifecycle config:'
                    );
                    expect(await readFile(Path.join(root, 'nx.json'), 'utf8')).to.equal('{}');

                    await lifecycle([...flags]);
                    expect(await readFile(Path.join(root, 'nx.json'), 'utf8')).to.include(
                        'build:run'
                    );
                }
            );
        }

        withConfig.test(
            'Takes check from the config file, unless a flag says otherwise',
            async function (this: Context, { root, lifecycle }) {
                this.timeout(60_000);
                await writeJson(Path.join(root, 'lifecycle.json'), {
                    check: false,
                    dryRun: true,
                    stages,
                    bindings,
                });

                await expect(lifecycle(['--check'])).to.be.rejectedWith(
                    'These files are out of date with the lifecycle config:'
                );

                await lifecycle([]);
                expect(await readFile(Path.join(root, 'nx.json'), 'utf8')).to.equal('{}');

                await lifecycle(['--no-dry-run']);
                expect(await readFile(Path.join(root, 'nx.json'), 'utf8')).to.include('build:run');
            }
        );

        withConfig.test(
            'Refuses a bound target no project has, unless --allow-unused-bindings',
            async function (this: Context, { root, lifecycle }) {
                this.timeout(60_000);
                await writeJson(Path.join(root, 'packages/a/package.json'), {
                    name: 'a',
                    scripts: { unit: 'echo unit' },
                });
                await writeJson(Path.join(root, 'lifecycle.json'), {
                    stages: { ...stages, test: {} },
                    // `unit` is only a package.json script
                    bindings: { ...bindings, unit: 'test', lnit: 'test' },
                });

                const thrown: unknown = await expect(lifecycle(['--write'])).to.be.rejectedWith(
                    Error
                );
                expect(thrown).to.have.property(
                    'stderr',
                    'Bound target lnit is not defined in any project, so the binding does nothing. Correct or remove it, or set allowUnusedBindings if projects add the target later\n'
                );
                expect(await readFile(Path.join(root, 'nx.json'), 'utf8')).to.equal('{}');

                await lifecycle(['--write', '--allow-unused-bindings']);
                expect(await readFile(Path.join(root, 'nx.json'), 'utf8')).to.include('lnit');
            }
        );

        withConfig.test(
            'Refuses a stage that depends on an unknown name, before writing anything',
            async function (this: Context, { root, lifecycle }) {
                this.timeout(60_000);
                await writeJson(Path.join(root, 'lifecycle.json'), {
                    stages: { ...stages, test: { dependsOn: ['biuld', 'compile'] } },
                    bindings,
                });

                const thrown: unknown = await expect(lifecycle(['--write'])).to.be.rejectedWith(
                    Error
                );

                expect(thrown).to.have.property(
                    'stderr',
                    'Stage test depends on biuld, which is not a stage, or a target of any project, so Nx would run nothing for it. Correct the name, or remove it from the dependsOn of the stage\n'
                );
                expect(await readFile(Path.join(root, 'nx.json'), 'utf8')).to.equal('{}');
            }
        );

        withConfig.test(
            'Refuses a package.json script with the name of a stage, before writing anything',
            async function (this: Context, { root, lifecycle }) {
                this.timeout(60_000);
                const packageJson = { name: 'a', scripts: { build: 'echo script', docs: 'echo' } };
                await writeJson(Path.join(root, 'packages/a/package.json'), packageJson);

                const thrown: unknown = await expect(lifecycle(['--write'])).to.be.rejectedWith(
                    Error
                );
                expect(thrown).to.have.property(
                    'stderr',
                    'a has a target of its own named build, such as a package.json script, which Nx runs instead of the stage. Rename the script and bind it to a hook, or keep Nx from making it a target, by listing only the others in nx.includedScripts of the package.json\n'
                );
                expect(await readFile(Path.join(root, 'nx.json'), 'utf8')).to.equal('{}');

                await writeJson(Path.join(root, 'packages/a/package.json'), {
                    ...packageJson,
                    nx: { includedScripts: ['docs'] },
                });
                await lifecycle(['--write']);
                expect(await readFile(Path.join(root, 'nx.json'), 'utf8')).to.include('build:run');
            }
        );

        withConfig.test(
            'Refuses a bound target in a project with only a package.json, before writing anything',
            async function (this: Context, { root, lifecycle }) {
                this.timeout(60_000);
                await writeJson(Path.join(root, 'package.json'), {
                    name: 'workspace',
                    private: true,
                    workspaces: ['packages/*'],
                });
                const path = Path.join(root, 'packages/c/package.json');
                await writeJson(path, { name: 'c', scripts: { compile: 'echo', docs: 'echo' } });

                const thrown: unknown = await expect(lifecycle(['--write'])).to.be.rejectedWith(
                    Error
                );
                expect(thrown).to.have.property(
                    'stderr',
                    'c: compile is bound to build:run, but nx-lifecycle only adds lifecycle targets to projects with a project.json. Add one\n'
                );
                expect(await readFile(Path.join(root, 'nx.json'), 'utf8')).to.equal('{}');

                // Nothing is lost in one without a bound target
                await writeJson(path, { name: 'c', scripts: { docs: 'echo' } });
                await lifecycle(['--write']);
                await writeJson(path, { name: 'c', scripts: { compile: 'echo' } });
                await writeJson(Path.join(root, 'packages/c/project.json'), {});
                await lifecycle(['--write']);
                expect(
                    await readFile(Path.join(root, 'packages/c/project.json'), 'utf8')
                ).to.include('build:run');
            }
        );

        withConfig.test(
            'Fails on a missing config file',
            async function (this: Context, { root, lifecycle }) {
                this.timeout(60_000);

                const thrown: unknown = await expect(
                    lifecycle(['--config-file', './does-not-exist.json'])
                ).to.be.rejectedWith(Error);

                expect(thrown).to.have.property(
                    'stderr',
                    `does-not-exist.json not found in ${root}. Create it with your stages and bindings, or set configFile (--config-file) to its path\n`
                );
            }
        );

        withConfig.test(
            'Refuses --cwd passed twice',
            async function (this: Context, { lifecycle }) {
                this.timeout(60_000);

                const thrown: unknown = await expect(
                    lifecycle(['--write', '--cwd', 'packages/a', '--cwd', 'packages/b'])
                ).to.be.rejectedWith(Error);

                expect(thrown).to.have.property(
                    'stderr',
                    "cwd must be a path or a URL, not [ 'packages/a', 'packages/b' ]. Set cwd (--cwd) to the directory the config file is in\n"
                );
            }
        );

        withConfig.test(
            'Leaves an unexpected error uncaught',
            async function (this: Context, { root, lifecycle }) {
                this.timeout(60_000);
                // Biome fails on its config as the targets are written, whatever the user's permissions (CI runs as
                // root, which a read-only project.json wouldn't stop)
                await writeFile(Path.join(root, 'biome.json'), '{ "formatter": ');

                const thrown: unknown = await expect(lifecycle(['--write'])).to.be.rejectedWith(
                    Error
                );

                // As Node.js prints an error nobody caught, with its stack, rather than a message of the CLI's
                expect(thrown)
                    .to.have.property('stderr')
                    .that.contains('FormatFileError')
                    .and.contains('\n    at ');
            }
        );

        withConfig.test(
            'Fails to explain without a config file',
            async function (this: Context, { root, lifecycle }) {
                this.timeout(60_000);
                await rm(Path.join(root, 'lifecycle.json'));

                const thrown: unknown = await expect(
                    lifecycle(['explain', 'a'])
                ).to.be.rejectedWith(Error);

                expect(thrown).to.have.property(
                    'stderr',
                    `lifecycle.json not found in ${root}. Create it with your stages and bindings, or set configFile (--config-file) to its path\n`
                );
            }
        );

        withConfig.test(
            'Explains a stage from the config file',
            async function (this: Context, { lifecycle }) {
                this.timeout(60_000);

                const { stdout } = await lifecycle(['explain', 'a', 'build']);

                expect(stdout).to.equal(
                    [
                        'a',
                        '',
                        '1. build',
                        '   after: ^build (no upstream projects)',
                        '   build:run',
                        '     compile',
                        '',
                    ].join('\n')
                );
            }
        );

        withConfig.test(
            'Fails to explain an unknown project',
            async function (this: Context, { lifecycle }) {
                this.timeout(60_000);

                const thrown: unknown = await expect(
                    lifecycle(['explain', 'unknown'])
                ).to.be.rejectedWith(Error);

                expect(thrown).to.have.property('stderr', 'Project unknown not found\n');
            }
        );
    });
});
