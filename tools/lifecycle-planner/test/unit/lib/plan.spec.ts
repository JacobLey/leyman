import type { BoundLifecycleTarget, LifecycleConfig, LifecycleTarget } from 'lifecycle-planner';
import type { ObjectDependency } from '#test/helpers/formats.js';
import { expectTypeOf } from 'expect-type';
import { expect } from '@leyman/expect';
import { planLifecycle } from 'lifecycle-planner';
import { suite, test } from 'mocha-chain';
import { deepFreeze, objectFormat, turboFormat } from '#test/helpers/formats.js';

const plan = (config: LifecycleConfig<string>) => planLifecycle(deepFreeze(config), turboFormat);

suite('planLifecycle', () => {
    test('Generates an anchor and a stage target for a stage without hooks', () => {
        const { lifecycleTargets } = plan({
            stages: { build: { dependsOn: ['^build'] } },
            bindings: {},
        });

        expect([...lifecycleTargets]).to.deep.equal([
            ['build:_', { name: 'build:_', stage: 'build', kind: 'anchor', dependsOn: ['^build'] }],
            [
                'build',
                {
                    name: 'build',
                    stage: 'build',
                    kind: 'base',
                    dependsOn: ['build:_'],
                    hasHooks: false,
                    previousHook: 'build:_',
                },
            ],
        ]);
    });

    test('Chains hooks in order between the anchor and the stage target', () => {
        const { lifecycleTargets } = plan({
            stages: { test: { hooks: ['compile', 'run'] } },
            bindings: {},
        });

        expect([...lifecycleTargets]).to.deep.equal([
            ['test:_', { name: 'test:_', stage: 'test', kind: 'anchor', dependsOn: [] }],
            [
                'test:compile',
                {
                    name: 'test:compile',
                    stage: 'test',
                    kind: 'hook',
                    dependsOn: ['test:_'],
                    previousHook: 'test:_',
                },
            ],
            [
                'test:run',
                {
                    name: 'test:run',
                    stage: 'test',
                    kind: 'hook',
                    dependsOn: ['test:compile'],
                    previousHook: 'test:compile',
                },
            ],
            [
                'test',
                {
                    name: 'test',
                    stage: 'test',
                    kind: 'base',
                    dependsOn: ['test:run'],
                    hasHooks: true,
                    previousHook: 'test:run',
                },
            ],
        ]);
    });

    test('Maps each bound target to its hook', () => {
        const { lifecycleTargets, boundTargets } = plan({
            stages: { build: {}, test: { hooks: ['compile', 'run'] } },
            bindings: { tsc: 'build', mocha: 'test:run' },
        });

        expect([...boundTargets]).to.deep.equal([
            ['tsc', lifecycleTargets.get('build')],
            ['mocha', lifecycleTargets.get('test:run')],
        ]);
    });

    test('Keeps the type of the dependencies', () => {
        const { lifecycleTargets, boundTargets } = planLifecycle(
            {
                stages: { build: { dependsOn: [{ target: 'build', dependencies: true }] } },
                bindings: {},
            },
            objectFormat
        );

        expectTypeOf(lifecycleTargets).toEqualTypeOf<
            ReadonlyMap<string, LifecycleTarget<ObjectDependency>>
        >();
        expectTypeOf(boundTargets).toEqualTypeOf<ReadonlyMap<string, BoundLifecycleTarget>>();
        expect(lifecycleTargets.get('build:_')!.dependsOn).to.deep.equal([
            { target: 'build', dependencies: true },
        ]);
    });

    suite('Rejects', () => {
        test('A binding named after a lifecycle target', () => {
            expect(() =>
                plan({ stages: { overlap: {} }, bindings: { overlap: 'overlap' } })
            ).to.throw(
                'Bound target overlap has the name of stage overlap, which the lifecycle generates. Rename the target, or remove its binding'
            );
        });

        test('A binding to a hook that does not exist', () => {
            expect(() =>
                plan({
                    stages: { myStage: {}, withHooks: { hooks: ['pre', 'run'] } },
                    bindings: { myTarget: 'doesNotExist' },
                })
            ).to.throw(
                'Target myTarget is bound to doesNotExist, which is not a stage or hook. Bind it to one of myStage, withHooks:pre, withHooks:run, or add doesNotExist to the stages'
            );
        });

        test('A binding to an anchor', () => {
            expect(() =>
                plan({ stages: { myStage: {} }, bindings: { myTarget: 'myStage:_' } })
            ).to.throw('Target myTarget cannot be part of anchor hook myStage:_');
        });

        test('A binding to a stage with hooks', () => {
            expect(() =>
                plan({
                    stages: { myStage: { hooks: ['hookName'] } },
                    bindings: { myTarget: 'myStage' },
                })
            ).to.throw(
                'Target myTarget cannot be part of stage myStage, which has hooks. Use format myStage:<hook>'
            );
        });

        test('A stage that depends on the anchor of another stage', () => {
            expect(() =>
                plan({
                    stages: { firstStage: {}, secondStage: { dependsOn: ['firstStage:_'] } },
                    bindings: {},
                })
            ).to.throw(
                'Lifecycle stage secondStage cannot depend on firstStage:_, which is internal to stage firstStage. Depend on firstStage instead'
            );
        });

        test('A stage that depends on a hook of another stage, suggesting the stage written the same way', () => {
            expect(() =>
                plan({
                    stages: {
                        firstStage: { hooks: ['hookName'] },
                        secondStage: { dependsOn: ['web#firstStage:hookName'] },
                    },
                    bindings: {},
                })
            ).to.throw(
                'Lifecycle stage secondStage cannot depend on web#firstStage:hookName, which is internal to stage firstStage. Depend on web#firstStage instead'
            );
        });

        test('A stage that depends on an upstream anchor, suggesting the upstream stage', () => {
            expect(() =>
                plan({
                    stages: { firstStage: {}, secondStage: { dependsOn: ['^firstStage:_'] } },
                    bindings: {},
                })
            ).to.throw('Depend on ^firstStage instead');
        });

        test('A stage that depends on an anchor its label does not name, suggesting the stage', () => {
            expect(() =>
                planLifecycle(
                    {
                        stages: { firstStage: {}, secondStage: { dependsOn: ['firstStage:_'] } },
                        bindings: {},
                    },
                    { ...turboFormat, getLabel: () => 'the first dependency' }
                )
            ).to.throw(
                'Lifecycle stage secondStage cannot depend on the first dependency, which is internal to stage firstStage. Depend on firstStage instead'
            );
        });

        test('A repeated hook', () => {
            expect(() =>
                plan({ stages: { myStage: { hooks: ['a', 'a'] } }, bindings: {} })
            ).to.throw('Lifecycle stage myStage lists hook a more than once');
        });

        test('A hook named after the anchor', () => {
            expect(() => plan({ stages: { myStage: { hooks: ['_'] } }, bindings: {} })).to.throw(
                'Lifecycle stage myStage cannot have a hook named _, which is reserved for its anchor myStage:_'
            );
        });

        test('An empty hook name', () => {
            expect(() => plan({ stages: { myStage: { hooks: [''] } }, bindings: {} })).to.throw(
                'Lifecycle stage myStage cannot have an empty hook name'
            );
        });

        test('A stage named after a hook of another stage', () => {
            expect(() =>
                plan({ stages: { myStage: { hooks: ['a'] }, 'myStage:a': {} }, bindings: {} })
            ).to.throw(
                'Lifecycle target myStage:a is generated by both hook a of stage myStage and stage myStage:a'
            );
        });

        test('A stage named after the anchor of another stage', () => {
            expect(() => plan({ stages: { myStage: {}, 'myStage:_': {} }, bindings: {} })).to.throw(
                'Lifecycle target myStage:_ is generated by both the anchor of stage myStage and stage myStage:_'
            );
        });

        test('Hooks of different stages that generate the same target', () => {
            expect(() =>
                plan({
                    stages: { myStage: { hooks: ['a:b'] }, 'myStage:a': { hooks: ['b'] } },
                    bindings: {},
                })
            ).to.throw(
                'Lifecycle target myStage:a:b is generated by both hook a:b of stage myStage and hook b of stage myStage:a'
            );
        });
    });
});
