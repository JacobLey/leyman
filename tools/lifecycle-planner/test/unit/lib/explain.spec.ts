import type { BoundLifecycleTarget, LifecycleExplanation, LifecycleView } from 'lifecycle-planner';
import { expectTypeOf } from 'expect-type';
import { expect } from '@leyman/expect';
import {
    explainLifecycle,
    formatExplanation,
    getStageNames,
    planLifecycle,
} from 'lifecycle-planner';
import { suite, test } from 'mocha-chain';
import { deepFreeze, turboFormat } from '#test/helpers/formats.js';

suite('explain', () => {
    const plan = planLifecycle(
        deepFreeze({
            stages: {
                test: { hooks: ['run', 'report'], dependsOn: ['build'] },
                prepare: {},
                build: { hooks: ['pre', 'run'], dependsOn: ['^build', 'prepare'] },
                verify: { dependsOn: ['test', 'lint', 'web#build'] },
            },
            bindings: {
                codegen: 'prepare',
                tsc: 'build:run',
                swc: 'build:run',
                mocha: 'test:run',
                e2e: 'test:run',
                coverage: 'test:report',
            },
        }),
        turboFormat
    );

    /**
     * A package `a` that runs `codegen`, `tsc`, `mocha` and `e2e`, and depends on `c`.
     * Each bound target's other dependencies are listed as the backend would render them.
     */
    const view: LifecycleView<string> = {
        project: 'a',
        getLocalTask: dependency =>
            dependency.startsWith('^') || dependency.includes('#') ? undefined : dependency,
        explainStageDependency: (dependency, stage) =>
            dependency.startsWith('^')
                ? { label: dependency, upstream: stage === 'build' ? ['c'] : [] }
                : { label: dependency },
        explainBoundTarget: (target, hook) => {
            const dependsOn: Record<string, readonly string[]> = {
                codegen: [],
                tsc: [],
                mocha: [],
                e2e: ['mocha', 'web#build'],
            };
            const dependencies = dependsOn[target];
            if (!dependencies) {
                return null;
            }
            // Rendering the previous hook shows that the view receives it
            return target === 'tsc'
                ? [{ label: `not ${hook.previousHook}` }]
                : dependencies.map(label => ({ label }));
        },
    };

    test('Lists the stages in the order they are declared', () => {
        expect(getStageNames(plan)).to.deep.equal(['test', 'prepare', 'build', 'verify']);
    });

    test('Orders every stage after the stages of the same package it depends on', () => {
        const explanation = explainLifecycle({ plan, view });

        expectTypeOf(explanation).toEqualTypeOf<LifecycleExplanation>();
        expect(explanation.project).to.equal('a');
        expect(explanation.stages.map(stage => stage.name)).to.deep.equal([
            'prepare',
            'build',
            'test',
            'verify',
        ]);
    });

    test('Only explains a stage and the stages it runs after', () => {
        const explanation = explainLifecycle({ plan, view, stage: 'build' });

        expect(explanation.stages.map(stage => stage.name)).to.deep.equal(['prepare', 'build']);
    });

    test('Lists hooks with the bound targets the package runs', () => {
        const { stages } = explainLifecycle({ plan, view, stage: 'test' });

        expect(stages.find(stage => stage.name === 'build')).to.deep.equal({
            name: 'build',
            dependsOn: [{ label: '^build', upstream: ['c'] }, { label: 'prepare' }],
            hooks: [
                { name: 'build:pre', targets: [] },
                {
                    name: 'build:run',
                    targets: [{ name: 'tsc', dependsOn: [{ label: 'not build:pre' }] }],
                },
            ],
            hasHooks: true,
        });
        expect(stages.find(stage => stage.name === 'test')!.hooks).to.deep.equal([
            {
                name: 'test:run',
                targets: [
                    { name: 'mocha', dependsOn: [] },
                    { name: 'e2e', dependsOn: [{ label: 'mocha' }, { label: 'web#build' }] },
                ],
            },
            { name: 'test:report', targets: [] },
        ]);
    });

    test('Asks the view about each bound target with the hook it runs in', () => {
        const asked: [string, BoundLifecycleTarget][] = [];
        explainLifecycle({
            plan,
            view: {
                ...view,
                explainBoundTarget: (target, hook) => {
                    asked.push([target, hook]);
                    return null;
                },
            },
            stage: 'prepare',
        });

        expect(asked).to.deep.equal([['codegen', plan.boundTargets.get('codegen')]]);
    });

    test('Lists targets bound to a stage without hooks under the stage', () => {
        const { stages } = explainLifecycle({ plan, view, stage: 'prepare' });

        expect(stages).to.deep.equal([
            {
                name: 'prepare',
                dependsOn: [],
                hooks: [{ name: 'prepare', targets: [{ name: 'codegen', dependsOn: [] }] }],
                hasHooks: false,
            },
        ]);
    });

    test('Fails on an unknown stage', () => {
        expect(() => explainLifecycle({ plan, view, stage: 'build:run' })).to.throw(
            'Stage build:run not found. Stages: test, prepare, build, verify'
        );
    });

    suite('formatExplanation', () => {
        test('Formats an outline', () => {
            expect(formatExplanation(explainLifecycle({ plan, view }))).to.equal(
                [
                    'a',
                    '',
                    '1. prepare',
                    '   codegen',
                    '',
                    '2. build',
                    '   after: ^build (c); prepare',
                    '   build:pre (nothing bound)',
                    '   build:run',
                    '     tsc (also after: not build:pre)',
                    '',
                    '3. test',
                    '   after: build',
                    '   test:run',
                    '     mocha',
                    '     e2e (also after: mocha; web#build)',
                    '   test:report (nothing bound)',
                    '',
                    '4. verify',
                    '   after: test; lint; web#build',
                ].join('\n')
            );
        });

        test('Says when a ^ dependency has no upstream projects', () => {
            const explanation: LifecycleExplanation = {
                project: 'a',
                stages: [
                    {
                        name: 'build',
                        dependsOn: [{ label: '^build', upstream: [] }],
                        hooks: [
                            {
                                name: 'build',
                                targets: [
                                    {
                                        name: 'tsc',
                                        dependsOn: [{ label: '^tsc', upstream: ['b', 'c'] }],
                                    },
                                ],
                            },
                        ],
                        hasHooks: false,
                    },
                ],
            };

            expect(formatExplanation(explanation)).to.equal(
                [
                    'a',
                    '',
                    '1. build',
                    '   after: ^build (no upstream projects)',
                    '   tsc (also after: ^tsc (b, c))',
                ].join('\n')
            );
        });

        test('Names the packages as the task runner does', () => {
            const explanation: LifecycleExplanation = {
                project: 'a',
                stages: [
                    {
                        name: 'build',
                        dependsOn: [{ label: '^build', upstream: [] }],
                        hooks: [{ name: 'build', targets: [] }],
                        hasHooks: false,
                    },
                ],
            };

            expect(formatExplanation(explanation, { packages: 'packages' })).to.equal(
                ['a', '', '1. build', '   after: ^build (no upstream packages)'].join('\n')
            );
        });

        test('Prints only the name of a package without stages', () => {
            expect(formatExplanation({ project: 'a', stages: [] })).to.equal('a');
        });
    });
});
