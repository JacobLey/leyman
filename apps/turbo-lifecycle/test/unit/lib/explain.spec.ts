import type { DryRunTask } from '#internal/lib/schema.js';
import { expect } from '@leyman/expect';
import { explainLifecycle, formatExplanation, planLifecycle } from 'lifecycle-planner';
import { suite, test } from 'mocha-chain';
import { viewDryRun } from '#internal/lib/explain.js';
import { turboDependencyFormat } from '#internal/lib/turbo-json.js';

const plan = planLifecycle(
    {
        stages: {
            build: { dependsOn: ['^build', '//#codegen'], hooks: ['pre', 'run'] },
            test: { dependsOn: ['build', 'web#build'] },
        },
        bindings: { codegen: 'build:pre', compile: 'build:run', unit: 'test', e2e: 'test' },
    },
    turboDependencyFormat
);

/**
 * A dry run task, as Turborepo prints it.
 *
 * @param taskId - `pkg#task`
 * @param dependencies - task ids it runs after
 * @param command - script, or Turborepo's placeholder for none
 * @returns the entry of `tasks` in `--dry=json` output
 */
const task = (taskId: string, dependencies: string[], command = 'run-it'): DryRunTask => {
    const [pkg, name] = taskId.split('#') as [string, string];
    return { task: name, package: pkg, taskId, command, dependencies };
};

/**
 * `app` depends on `ui` and `utils`, which `ui` depends on too.
 * `app` has no `codegen` script, opts out of `e2e`, and its `compile` also waits for `ui`'s.
 */
const tasks = new Map(
    [
        task('//#codegen', []),
        task('ui#build', [], '<NONEXISTENT>'),
        task('ui#compile', []),
        task('utils#build', [], '<NONEXISTENT>'),
        task('web#build', [], '<NONEXISTENT>'),
        task(
            'app#build:_',
            ['//#codegen', 'ui#build', 'utils#build', 'app#prepare'],
            '<NONEXISTENT>'
        ),
        task('app#prepare', []),
        task('app#codegen', ['app#build:_'], '<NONEXISTENT>'),
        task('app#build:pre', ['app#build:_', 'app#codegen'], '<NONEXISTENT>'),
        // A hook of the same name in another package is a dependency like any other
        task('ui#build:pre', [], '<NONEXISTENT>'),
        task('app#compile', ['app#build:pre', 'app#prepare', 'ui#compile', 'ui#build:pre']),
        task('app#build:run', ['app#build:pre', 'app#compile'], '<NONEXISTENT>'),
        task('app#build', ['app#build:run'], '<NONEXISTENT>'),
        task('app#test:_', ['app#build', 'web#build'], '<NONEXISTENT>'),
        task('app#unit', ['app#test:_']),
        task('app#e2e', ['app#test:_'], '<OPT OUT>'),
        task('app#test', ['app#test:_', 'app#unit', 'app#e2e'], '<NONEXISTENT>'),
    ].map(dryRunTask => [dryRunTask.taskId, dryRunTask])
);

const view = viewDryRun('app', tasks);

suite('viewDryRun', () => {
    test('Names the package', () => {
        expect(view.project).to.equal('app');
    });

    test('Only a dependency without ^ or # runs in the same package', () => {
        expect(
            ['build', '^build', 'web#build', '//#codegen'].map(dependency =>
                view.getLocalTask(dependency)
            )
        ).to.deep.equal(['build', undefined, undefined, undefined]);
    });

    test('Lists the upstream packages whose task the anchor runs after for a ^ dependency', () => {
        expect(view.explainStageDependency('^build', 'build')).to.deep.equal({
            label: '^build',
            upstream: ['ui', 'utils'],
        });
    });

    test('Labels any other stage dependency as written', () => {
        expect(view.explainStageDependency('//#codegen', 'build')).to.deep.equal({
            label: '//#codegen',
        });
    });

    test('Leaves out a bound task without a script', () => {
        expect(view.explainBoundTarget('codegen', plan.boundTargets.get('codegen')!)).to.equal(
            null
        );
    });

    test('Leaves out a bound task whose command is opted out', () => {
        expect(view.explainBoundTarget('e2e', plan.boundTargets.get('e2e')!)).to.equal(null);
    });

    test('Lists the other dependencies of a bound task, in the same package by task name', () => {
        expect(view.explainBoundTarget('compile', plan.boundTargets.get('compile')!)).to.deep.equal(
            [{ label: 'prepare' }, { label: 'ui#compile' }, { label: 'ui#build:pre' }]
        );
    });

    test('Explains the outline Turborepo runs', () => {
        expect(
            formatExplanation(explainLifecycle({ plan, view }), { packages: 'packages' })
        ).to.equal(
            [
                'app',
                '',
                '1. build',
                '   after: ^build (ui, utils); //#codegen',
                '   build:pre (nothing bound)',
                '   build:run',
                '     compile (also after: prepare; ui#compile; ui#build:pre)',
                '',
                '2. test',
                '   after: build; web#build',
                '   unit',
            ].join('\n')
        );
    });
});
