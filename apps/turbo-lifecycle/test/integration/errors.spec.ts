import type { Context } from 'mocha';
import type { Workspace } from '#test/helpers/workspace.js';
import { mkdir, rm } from 'node:fs/promises';
import Path from 'node:path';
import { expect } from '@leyman/expect';
import { beforeEach, suite } from 'mocha-chain';
import { bindings, createWorkspace, stages } from '#test/helpers/workspace.js';

/**
 * Runs turbo-lifecycle where it must fail, and resolves with what it printed.
 *
 * @param workspace - workspace to run in
 * @param args - command line arguments
 * @returns stderr
 */
const failure = async (
    workspace: Workspace,
    args: readonly string[] = ['--write']
): Promise<string> => {
    const thrown = (await expect(workspace.lifecycle(args)).to.be.rejectedWith(Error)) as {
        stderr: string;
        code: number;
    };
    expect(thrown.code).to.equal(1);
    return thrown.stderr;
};

suite('Errors and modes', () => {
    const withWorkspace = beforeEach(async function (this: Context) {
        this.timeout(10_000);
        return { workspace: await createWorkspace() };
    });

    withWorkspace.afterEach(async ({ workspace }) => {
        await workspace.remove();
    });

    suite('lifecycle.json', () => {
        withWorkspace.test('Missing', async ({ workspace }) => {
            expect(await failure(workspace, ['--config-file', 'stages.json'])).to.equal(
                'stages.json not found. Create it with your stages and bindings, or pass its path with --config-file\n'
            );
        });

        withWorkspace.test('Not JSON', async ({ workspace }) => {
            await workspace.write('lifecycle.json', '{ "stages": ');

            expect(await failure(workspace)).to.match(
                /^lifecycle\.json is not a valid lifecycle config: /v
            );
        });

        withWorkspace.test('Not a lifecycle config', async ({ workspace }) => {
            await workspace.write('lifecycle.json', { stages: { build: { hooks: ['_'] } } });

            expect(await failure(workspace)).to.contain(
                "lifecycle.json is not a valid lifecycle config: Value does not match schema:\n  /bindings: must have required property 'bindings'"
            );
        });

        withWorkspace.test('A misspelled field of a stage', async ({ workspace }) => {
            await workspace.write('lifecycle.json', {
                stages: { build: { dependOn: ['^build'] } },
                bindings: {},
            });

            expect(await failure(workspace)).to.contain(
                '/stages/build/dependOn: must NOT have additional properties'
            );
        });

        withWorkspace.test(
            'Stages and bindings that do not work together',
            async ({ workspace }) => {
                await workspace.write('lifecycle.json', { stages, bindings: { lint: 'check' } });

                expect(await failure(workspace)).to.equal(
                    'Invalid lifecycle.json: Target lint cannot be part of stage check, which has hooks. Use format check:<hook>\n'
                );
            }
        );

        suite('Turborepo syntax in a name', () => {
            for (const [binding, task, entry] of [
                ['//#fmt', 'fmt', '//#fmt'],
                ['a#compile', 'compile', 'a#compile'],
                ['^compile', 'compile', 'pkg#compile'],
            ] as const) {
                withWorkspace.test(`Binding ${binding}`, async ({ workspace }) => {
                    await workspace.write('lifecycle.json', {
                        stages,
                        bindings: { ...bindings, [binding]: 'check:lint' },
                    });

                    expect(await failure(workspace)).to.equal(
                        `Invalid lifecycle.json: binding ${binding} names a package or dependency, not a task. Bind the plain task name ${task}: a root ${entry} entry in turbo.json gets its hook automatically\n`
                    );
                });
            }

            withWorkspace.test('Stage', async ({ workspace }) => {
                await workspace.write('lifecycle.json', {
                    stages: { ...stages, 'web#build': {} },
                    bindings,
                });

                expect(await failure(workspace)).to.equal(
                    'Invalid lifecycle.json: stage web#build has # or ^ in its name, which Turborepo reads as a package or dependency. Rename the stage\n'
                );
            });

            withWorkspace.test('Hook', async ({ workspace }) => {
                await workspace.write('lifecycle.json', {
                    stages: { ...stages, check: { hooks: ['^lint'] } },
                    bindings: { ...bindings, lint: 'check:^lint' },
                });

                expect(await failure(workspace)).to.equal(
                    'Invalid lifecycle.json: hook ^lint of stage check has # or ^ in its name, which Turborepo reads as a package or dependency. Rename the hook\n'
                );
            });

            withWorkspace.test('Leaves turbo.json as it was', async ({ workspace }) => {
                const before = await workspace.read('turbo.json');
                await workspace.write('lifecycle.json', {
                    stages,
                    bindings: { ...bindings, '//#fmt': 'check:lint' },
                });

                await failure(workspace);

                expect(await workspace.read('turbo.json')).to.equal(before);
            });
        });

        withWorkspace.test('A directory', async ({ workspace }) => {
            await rm(Path.join(workspace.root, 'lifecycle.json'));
            await mkdir(Path.join(workspace.root, 'lifecycle.json'));

            expect(await failure(workspace)).to.equal(
                `${Path.join(workspace.root, 'lifecycle.json')} is not a readable file (EISDIR). Replace it with one\n`
            );
        });
    });

    suite('turbo.json', () => {
        withWorkspace.test('Missing', async ({ workspace }) => {
            await rm(Path.join(workspace.root, 'turbo.json'));

            expect(await failure(workspace)).to.equal(
                `No turbo.json in ${workspace.root}. Run turbo-lifecycle in the root of a Turborepo workspace, or pass it with --cwd\n`
            );
        });

        withWorkspace.test('A directory', async ({ workspace }) => {
            await rm(Path.join(workspace.root, 'turbo.json'));
            await mkdir(Path.join(workspace.root, 'turbo.json'));

            expect(await failure(workspace)).to.equal(
                `${Path.join(workspace.root, 'turbo.json')} is not a readable file (EISDIR). Replace it with one\n`
            );
        });

        withWorkspace.test("A package's, with extends", async ({ workspace }) => {
            await workspace.write('packages/a/turbo.json', { extends: ['//'], tasks: {} });
            await workspace.write('packages/a/lifecycle.json', { stages, bindings });

            expect(await failure(workspace, ['--cwd', 'packages/a'])).to.equal(
                `${Path.join(workspace.root, 'packages/a/turbo.json')} has "extends", so it is a package's config. Run turbo-lifecycle in the root of the Turborepo workspace, or pass it with --cwd\n`
            );
        });

        withWorkspace.test(
            "A task of the user's whose description has the marker",
            async ({ workspace }) => {
                const turboJson = `${JSON.stringify(
                    {
                        tasks: {
                            lint: { description: 'turbo-lifecycle: my linter', outputs: [] },
                            codegen: {},
                            compile: {},
                            unit: {},
                        },
                    },
                    null,
                    2
                )}\n`;
                await workspace.write('turbo.json', turboJson);

                expect(await failure(workspace)).to.equal(
                    'Task lint in turbo.json has a description starting with "turbo-lifecycle:", which marks the tasks turbo-lifecycle generates, but has fields turbo-lifecycle doesn\'t write. Change its description\n'
                );
                expect(await workspace.read('turbo.json')).to.equal(turboJson);
            }
        );

        withWorkspace.test('Next to turbo.jsonc', async ({ workspace }) => {
            await workspace.write('turbo.jsonc', await workspace.read('turbo.json'));

            expect(await failure(workspace)).to.equal(
                `Found both turbo.json and turbo.jsonc in ${workspace.root}. Remove one of them\n`
            );
        });

        withWorkspace.test('A stage depends on a stale task', async ({ workspace }) => {
            await workspace.lifecycle(['--write']);
            await workspace.write('lifecycle.json', {
                stages: { ...stages, check: {}, verify: { dependsOn: ['check:lint'] } },
                bindings: { ...bindings, lint: 'check' },
            });

            expect(await failure(workspace)).to.equal(
                'Lifecycle stage verify cannot depend on check:lint, which is a stale lifecycle target in turbo.json. Depend on a stage that lifecycle.json still has\n'
            );
        });

        withWorkspace.test('A task depends on a hook, by hand', async ({ workspace }) => {
            const turboJson = { tasks: { serve: { dependsOn: ['build:run'] } } };
            await workspace.write('turbo.json', turboJson);

            expect(await failure(workspace)).to.equal(
                'Task serve in turbo.json depends on build:run, which is internal to stage build. Depend on build instead, or remove the entry\n'
            );
            expect(JSON.parse(await workspace.read('turbo.json'))).to.deep.equal(turboJson);
        });

        withWorkspace.test('Rejected by Turborepo', async ({ workspace }) => {
            await workspace.write('turbo.json', { unknownKey: true, tasks: {} });

            expect(await failure(workspace)).to.match(/^turbo ls failed in /v);
        });
    });

    suite('Formatting', () => {
        withWorkspace.test(
            'A formatter failure restores the files and names the file',
            async ({ workspace }) => {
                // Trailing commas, which turbo-lifecycle and Turborepo accept but Biome rejects
                const turboJson = '{"tasks":{"lint":{},"codegen":{},"compile":{},"unit":{},},}\n';
                await workspace.write('turbo.json', turboJson);

                const stderr = await failure(workspace);

                expect(stderr).to.match(/^Biome failed to format turbo\.json:\n/v);
                expect(stderr).to.contain('turbo.json:');
                expect(stderr).to.match(/\nEvery file was restored as it was\.\n$/v);
                expect(await workspace.read('turbo.json')).to.equal(turboJson);
            }
        );

        withWorkspace.test("Prints Prettier's error", async ({ workspace }) => {
            const before = await workspace.read('turbo.json');
            // A config file makes Prettier the formatter, which then fails to read it
            await workspace.write('.prettierrc', '{ invalid');

            expect(await failure(workspace)).to.match(
                /^Prettier failed to format turbo\.json:\n.*prettierrc/v
            );
            expect(await workspace.read('turbo.json')).to.equal(before);
        });

        withWorkspace.test(
            'Formats with the config of the workspace root',
            async ({ workspace }) => {
                await workspace.write('biome.json', {
                    formatter: { indentStyle: 'space', indentWidth: 3 },
                });

                // From outside the workspace, where a config found from the process's directory would not apply
                await workspace.lifecycle(['--write', '--cwd', workspace.root], { cwd: '..' });

                expect(await workspace.read('turbo.json')).to.match(/^\{\n {3}"\$schema"/v);
            }
        );
    });

    withWorkspace.test('--cwd does not exist', async ({ workspace }) => {
        expect(await failure(workspace, ['--cwd', 'missing'])).to.equal(
            `Directory not found: ${Path.join(workspace.root, 'missing')}. Pass the workspace root, where turbo.json is, with --cwd\n`
        );
    });

    suite('Unexpected turbo output', () => {
        /**
         * Replaces the workspace's turbo with a script that prints `output`.
         *
         * @param workspace - workspace to change
         * @param output - what `turbo` prints on stdout
         */
        const fakeTurbo = async (workspace: Workspace, output: string): Promise<void> => {
            await rm(Path.join(workspace.root, 'node_modules/turbo'));
            await workspace.write('node_modules/turbo/package.json', {
                name: 'turbo',
                bin: { turbo: 'bin.js' },
            });
            await workspace.write(
                'node_modules/turbo/bin.js',
                `process.stdout.write(${JSON.stringify(output)});\n`
            );
        };

        withWorkspace.test('Not JSON', async ({ workspace }) => {
            await fakeTurbo(workspace, 'turbo 9.0.0\n');

            const stderr = await failure(workspace);

            expect(stderr).to.match(/^turbo ls --output=json printed output that isn't JSON \(/v);
            expect(stderr).to.match(/\)\. Is turbo a supported version\?\n$/v);
        });

        withWorkspace.test('JSON of another shape', async ({ workspace }) => {
            await fakeTurbo(workspace, '{"packages":[]}');

            const stderr = await failure(workspace);

            expect(stderr).to.match(
                /^turbo ls --output=json printed JSON turbo-lifecycle doesn't recognize\. Is turbo a supported version\?\n/v
            );
            expect(stderr).to.contain('/packages: must be object');
        });
    });

    withWorkspace.test('With a stack trace on an unexpected error', async ({ workspace }) => {
        // A broken install, which no message of turbo-lifecycle's could explain
        await rm(Path.join(workspace.root, 'node_modules/turbo'));
        await workspace.write('node_modules/turbo/package.json', { name: 'turbo' });

        expect(await failure(workspace)).to.match(/TypeError.*\n\s+at /v);
    });

    withWorkspace.test('turbo is not installed', async ({ workspace }) => {
        await rm(Path.join(workspace.root, 'node_modules/turbo'));

        expect(await failure(workspace)).to.equal(
            `turbo is not installed in ${workspace.root}. Add it to the devDependencies of the workspace root\n`
        );
    });

    withWorkspace.test('Reads a package turbo.jsonc', async ({ workspace }) => {
        await workspace.write('packages/a/turbo.jsonc', {
            extends: ['//'],
            tasks: { compile: { dependsOn: ['^compile'] } },
        });

        const { stdout } = await workspace.lifecycle(['--write']);

        expect(stdout).to.equal('Updating turbo.json\nUpdating packages/a/turbo.jsonc\n');
    });

    suite('Modes', () => {
        withWorkspace.test(
            'Warns of a binding no package has a script for',
            async ({ workspace }) => {
                await workspace.write('package.json', {
                    ...(JSON.parse(await workspace.read('package.json')) as object),
                    scripts: { release: 'echo release' },
                });
                await workspace.write('lifecycle.json', {
                    stages,
                    // `release` is a script of the root only
                    bindings: { ...bindings, complie: 'build:run', release: 'verify' },
                });

                const { stderr } = await workspace.lifecycle(['--write']);

                expect(stderr).to.equal(
                    'Bound task complie is not a script of any package. Is it a typo?\n'
                );
            }
        );

        for (const [where, options] of [
            ['in CI', { ci: true }],
            ['outside of CI', { ci: false }],
        ] as const) {
            for (const flags of [[], ['--check'], ['--ci'], ['--dry-run', '--check']]) {
                withWorkspace.test(
                    `Checks with ${flags.join(' ') || 'no flag'} ${where}, and ends with how to write`,
                    async ({ workspace }) => {
                        const before = await workspace.read('turbo.json');

                        const thrown: unknown = await expect(
                            workspace.lifecycle(flags, options)
                        ).to.be.rejectedWith(Error);

                        expect(thrown).to.deep.include({
                            code: 1,
                            stdout: '',
                            stderr: 'These files are out of date with lifecycle.json:\n  turbo.json\nTo update them, run the same command with --write\n',
                        });
                        expect(await workspace.read('turbo.json')).to.equal(before);
                    }
                );
            }

            for (const flag of ['--write', '--no-check', '--no-ci']) {
                withWorkspace.test(`Writes with ${flag} ${where}`, async ({ workspace }) => {
                    const { stdout } = await workspace.lifecycle([flag], options);

                    expect(stdout).to.equal('Updating turbo.json\n');
                    expect(await workspace.read('turbo.json')).to.include('build:run');
                });
            }

            withWorkspace.test(`Previews with --dry-run ${where}`, async ({ workspace }) => {
                const before = await workspace.read('turbo.json');

                const { stdout } = await workspace.lifecycle(['--dry-run'], options);

                expect(stdout).to.equal('Would update turbo.json\n');
                expect(await workspace.read('turbo.json')).to.equal(before);
            });
        }

        withWorkspace.test('--check prints nothing when up to date', async ({ workspace }) => {
            await workspace.lifecycle(['--write']);

            expect(await workspace.lifecycle(['--ci'])).to.deep.equal({ stdout: '', stderr: '' });
        });

        withWorkspace.test('--cwd runs in another directory', async ({ workspace }) => {
            const { stdout } = await workspace.lifecycle(['--write', '--cwd', '../..'], {
                cwd: 'packages/a',
            });

            expect(stdout).to.equal('Updating turbo.json\n');
        });
    });
});
