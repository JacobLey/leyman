import type { Context } from 'mocha';
import { expect } from '@leyman/expect';
import { beforeEach, suite } from 'mocha-chain';
import { bindings, createWorkspace, stages } from '#test/helpers/workspace.js';

interface DryRun {
    tasks: { taskId: string; dependencies: string[] }[];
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

            await workspace.lifecycle();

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

            await workspace.lifecycle();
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

            await workspace.lifecycle();
            await workspace.turbo(['run', 'verify']);
            const second = await workspace.turbo(['run', 'verify']);

            expect(second).to.match(/Cached:\s+8 cached, 8 total/v);
        }
    );

    withWorkspace.test(
        '--check fails once lifecycle.json changes, and passes once written',
        async function (this: Context, { workspace }) {
            this.timeout(30_000);

            await workspace.lifecycle();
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
                    'These files are out of date with lifecycle.json. Run turbo-lifecycle to update them:\n  turbo.json\n'
                );

            await workspace.lifecycle();
            await workspace.lifecycle(['--check']);
        }
    );

    withWorkspace.test('Removes a stale hook', async function (this: Context, { workspace }) {
        this.timeout(30_000);

        await workspace.lifecycle();
        await workspace.write('lifecycle.json', {
            stages: { ...stages, build: { dependsOn: ['^build'], hooks: ['run'] } },
            bindings: { ...bindings, codegen: 'build:run' },
        });
        await workspace.lifecycle();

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
                await workspace.lifecycle();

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
                await workspace.lifecycle();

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
            await workspace.lifecycle();

            // Up to date, so the run wrote what a run without the root package writes
            await workspace.lifecycle(['--check']);
            const dependsOn = await dependencies('verify');
            expect(dependsOn['b#compile']).to.deep.equal(['b#build:pre']);
        }
    );

    withWorkspace.test('Keeps comments', async function (this: Context, { workspace }) {
        this.timeout(30_000);

        await workspace.lifecycle();

        expect(await workspace.read('turbo.json')).to.contain('// Runs the linters');
    });
});
