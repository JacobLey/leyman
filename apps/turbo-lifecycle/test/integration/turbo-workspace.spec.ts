import type { Context } from 'mocha';
import type { Workspace } from '#test/helpers/workspace.js';
import { expect } from '@leyman/expect';
import { beforeEach, suite } from 'mocha-chain';
import { bindings, createWorkspace, stages } from '#test/helpers/workspace.js';

interface DryRun {
    tasks: { taskId: string; hash: string; dependencies: string[] }[];
}

/**
 * Runs turbo-lifecycle, then the workspace's own Turborepo on what it wrote.
 */
suite('Turborepo workspace', () => {
    const withWorkspace = beforeEach(async function (this: Context) {
        this.timeout(10_000);
        const workspace = await createWorkspace();
        const dependencies = async (task: string): Promise<Record<string, string[]>> => {
            const dryRun = JSON.parse(await workspace.turbo(['run', task, '--dry=json'])) as DryRun;
            return Object.fromEntries(
                dryRun.tasks.map(({ taskId, dependencies: taskDependencies }) => [
                    taskId,
                    taskDependencies.toSorted((a, b) => a.localeCompare(b)),
                ])
            );
        };
        return { workspace, dependencies };
    });

    withWorkspace.afterEach(async ({ workspace }) => {
        await workspace.remove();
    });

    withWorkspace.test(
        'Turborepo orders tasks by the lifecycle',
        async function (this: Context, { workspace, dependencies }) {
            this.timeout(30_000);

            await workspace.lifecycle(['--write']);

            const dependsOn = await dependencies('verify');
            expect(dependsOn['b#build:_']).to.deep.equal(['a#build']);
            expect(dependsOn['b#build:pre']).to.deep.equal(['b#build:_', 'b#codegen']);
            expect(dependsOn['b#compile']).to.deep.equal(['b#build:pre']);
            expect(dependsOn['b#build:run']).to.deep.equal(['b#build:pre', 'b#compile']);
            expect(dependsOn['b#build']).to.deep.equal(['b#build:run']);
            expect(dependsOn['b#unit']).to.deep.equal(['b#test:_']);
            expect(dependsOn['b#test:_']).to.deep.equal(['b#build']);
            expect(dependsOn['b#verify:_']).to.deep.equal(['b#check', 'b#test']);
        }
    );

    withWorkspace.test(
        'Runs the tasks in lifecycle order',
        async function (this: Context, { workspace }) {
            this.timeout(30_000);

            await workspace.lifecycle(['--write']);
            await workspace.turbo(['run', 'verify']);

            const logText = await workspace.read('log.txt');
            const log = logText.trim().split('\n');
            const byName = (a: string, b: string): number => a.localeCompare(b);
            expect(log.toSorted(byName)).to.deep.equal(
                ['a', 'b']
                    .flatMap(name => Object.keys(bindings).map(task => `${name}:${task}`))
                    .toSorted(byName)
            );
            const isBefore = (first: string, second: string): boolean =>
                log.indexOf(first) < log.indexOf(second);
            expect(isBefore('a:codegen', 'a:compile')).to.equal(true);
            expect(isBefore('a:compile', 'b:codegen')).to.equal(true);
            expect(isBefore('b:codegen', 'b:compile')).to.equal(true);
            expect(isBefore('b:compile', 'b:unit')).to.equal(true);
        }
    );

    withWorkspace.test(
        'A second run is all cache hits',
        async function (this: Context, { workspace }) {
            this.timeout(30_000);

            await workspace.lifecycle(['--write']);
            await workspace.turbo(['run', 'verify']);
            const second = await workspace.turbo(['run', 'verify']);

            expect(second).to.match(/Cached:\s+8 cached, 8 total/v);
        }
    );

    suite('A task with narrow inputs', () => {
        /**
         * The hash `b#lint` gets with `lint` bound to a hook, before and after an edit to package `a`'s source, which
         * `lint` never reads: its only input is its own config.
         *
         * @param workspace - created by `createWorkspace`
         * @param hook - hook `lint` is bound to
         * @returns the two hashes
         */
        const lintHashes = async (
            workspace: Workspace,
            hook: string
        ): Promise<readonly [string, string]> => {
            const hash = async (): Promise<string> => {
                const dryRun = JSON.parse(
                    await workspace.turbo(['run', 'verify', '--dry=json'])
                ) as DryRun;
                return dryRun.tasks.find(({ taskId }) => taskId === 'b#lint')!.hash;
            };
            await workspace.write('packages/b/turbo.json', {
                extends: ['//'],
                tasks: { lint: { inputs: ['lint.config'] } },
            });
            await workspace.write('packages/a/src/index.ts', 'export const a = 1;\n');
            await workspace.write('lifecycle.json', {
                stages,
                bindings: { ...bindings, lint: hook },
            });
            await workspace.lifecycle(['--write']);
            const before = await hash();
            await workspace.write('packages/a/src/index.ts', 'export const a = 2;\n');
            return [before, await hash()];
        };

        withWorkspace.test(
            'Misses the cache on any upstream edit when bound after build',
            async function (this: Context, { workspace }) {
                this.timeout(30_000);

                const [before, after] = await lintHashes(workspace, 'test:run');
                expect(after).to.not.equal(before);
            }
        );

        withWorkspace.test(
            'Keeps its hash in a stage that depends on nothing',
            async function (this: Context, { workspace }) {
                this.timeout(30_000);

                const [before, after] = await lintHashes(workspace, 'check:lint');
                expect(after).to.equal(before);
            }
        );
    });

    withWorkspace.test(
        '--check fails once lifecycle.json changes, and passes once written',
        async function (this: Context, { workspace }) {
            this.timeout(30_000);

            await workspace.lifecycle(['--write']);
            await workspace.lifecycle(['--check']);

            await workspace.write('lifecycle.json', {
                stages,
                bindings: { ...bindings, codegen: 'build:run' },
            });
            const thrown: unknown = await expect(
                workspace.lifecycle(['--check'])
            ).to.be.rejectedWith(Error);
            expect(thrown)
                .to.have.property('stderr')
                .that.equals(
                    'These files are out of date with lifecycle.json:\n  turbo.json\nTo update them, run the same command with --write\n'
                );

            await workspace.lifecycle(['--write']);
            await workspace.lifecycle(['--check']);
        }
    );

    withWorkspace.test('Removes a stale hook', async function (this: Context, { workspace }) {
        this.timeout(30_000);

        await workspace.lifecycle(['--write']);
        await workspace.write('lifecycle.json', {
            stages: { ...stages, build: { dependsOn: ['^build'], hooks: ['run'] } },
            bindings: { ...bindings, codegen: 'build:run' },
        });
        await workspace.lifecycle(['--write']);

        const turboJson = await workspace.read('turbo.json');
        expect(turboJson).to.not.contain('build:pre');
        const dependsOn = JSON.parse(
            await workspace.turbo(['run', 'build', '--dry=json'])
        ) as DryRun;
        expect(dependsOn.tasks.map(({ taskId }) => taskId)).to.not.include('b#build:pre');
    });

    suite('Package turbo.json', () => {
        withWorkspace.test(
            'A bound task that sets its own dependsOn gets its hook',
            async function (this: Context, { workspace, dependencies }) {
                this.timeout(30_000);

                await workspace.write('packages/b/turbo.json', {
                    extends: ['//'],
                    tasks: { unit: { dependsOn: ['^compile'] } },
                });
                await workspace.lifecycle(['--write']);

                expect(JSON.parse(await workspace.read('packages/b/turbo.json'))).to.deep.equal({
                    extends: ['//'],
                    tasks: { unit: { dependsOn: ['^compile', 'test:_'] } },
                });
                const dependsOn = await dependencies('verify');
                expect(dependsOn['b#unit']).to.deep.equal(['a#compile', 'b#test:_']);
            }
        );

        withWorkspace.test(
            'A task that extends the root dependsOn is left alone',
            async function (this: Context, { workspace, dependencies }) {
                this.timeout(30_000);

                const packageTurboJson = {
                    extends: ['//'],
                    tasks: { unit: { dependsOn: ['$TURBO_EXTENDS$', '^compile'] } },
                };
                await workspace.write('packages/b/turbo.json', packageTurboJson);
                await workspace.lifecycle(['--write']);

                expect(JSON.parse(await workspace.read('packages/b/turbo.json'))).to.deep.equal(
                    packageTurboJson
                );
                const dependsOn = await dependencies('verify');
                expect(dependsOn['b#unit']).to.deep.equal(['a#compile', 'b#test:_']);
            }
        );
    });

    withWorkspace.test(
        'A root listed as a package is processed as the root only',
        async function (this: Context, { workspace, dependencies }) {
            this.timeout(30_000);

            await workspace.write('pnpm-workspace.yaml', "packages:\n  - packages/*\n  - '.'\n");
            await workspace.lifecycle(['--write']);

            // Up to date, so the run wrote what a run without the root package writes
            await workspace.lifecycle(['--check']);
            const dependsOn = await dependencies('verify');
            expect(dependsOn['b#compile']).to.deep.equal(['b#build:pre']);
        }
    );

    withWorkspace.test('Keeps comments', async function (this: Context, { workspace }) {
        this.timeout(30_000);

        await workspace.lifecycle(['--write']);

        expect(await workspace.read('turbo.json')).to.contain('// Runs the linters');
    });
});
