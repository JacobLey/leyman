import type { ObjectDependency } from '#test/helpers/formats.js';
import { expectTypeOf } from 'expect-type';
import { expect } from '@leyman/expect';
import {
    getInternalTargets,
    planLifecycle,
    rewriteDependsOn,
    validateStaleDependencies,
} from 'lifecycle-planner';
import { suite, test } from 'mocha-chain';
import { deepFreeze, objectFormat, turboFormat } from '#test/helpers/formats.js';

const config = deepFreeze({
    stages: {
        build: { dependsOn: ['^build'] },
        test: { dependsOn: ['build'], hooks: ['compile', 'run'] },
        deploy: {},
    },
    bindings: { tsc: 'build', mocha: 'test:run' },
});
const plan = planLifecycle(config, turboFormat);

suite('getInternalTargets', () => {
    test('Returns the anchors and hooks, without the stages', () => {
        expect(getInternalTargets(plan)).to.deep.equal(
            new Set(['build:_', 'test:_', 'test:compile', 'test:run', 'deploy:_'])
        );
    });
});

suite('validateStaleDependencies', () => {
    test('Accepts stages that depend on no stale target', () => {
        validateStaleDependencies(
            { stages: config.stages, staleTargets: new Set(['lint']), configFile: 'turbo.json' },
            turboFormat
        );
    });

    test('Rejects a stage that depends on a stale target, naming the file that holds it', () => {
        expect(() => {
            validateStaleDependencies(
                {
                    stages: { myStage: { dependsOn: ['^removedStage'] } },
                    staleTargets: new Set(['removedStage']),
                    configFile: 'nx.json',
                },
                turboFormat
            );
        }).to.throw(
            'Lifecycle stage myStage cannot depend on ^removedStage, which is a stale lifecycle target in nx.json'
        );
    });
});

suite('rewriteDependsOn', () => {
    test('Keeps dependencies on targets outside the lifecycle and on stages', () => {
        expect(
            rewriteDependsOn(
                {
                    plan,
                    staleTargets: new Set(),
                    target: 'lint',
                    dependsOn: deepFreeze(['^lint', 'web#build', 'test']),
                },
                turboFormat
            )
        ).to.deep.equal(['^lint', 'web#build', 'test']);
    });

    test('Drops dependencies on anchors and hooks, however they are written', () => {
        expect(
            rewriteDependsOn(
                {
                    plan,
                    staleTargets: new Set(),
                    target: 'lint',
                    dependsOn: deepFreeze(['build:_', '^test:compile', 'web#test:run', 'prettier']),
                },
                turboFormat
            )
        ).to.deep.equal(['prettier']);
    });

    test('Drops dependencies on stale targets', () => {
        expect(
            rewriteDependsOn(
                {
                    plan,
                    staleTargets: new Set(['removed']),
                    target: 'lint',
                    dependsOn: deepFreeze(['^removed', '//#removed', 'prettier']),
                },
                turboFormat
            )
        ).to.deep.equal(['prettier']);
    });

    test('Adds the hook before its own to a bound target', () => {
        expect(
            rewriteDependsOn(
                {
                    plan,
                    staleTargets: new Set(),
                    target: 'mocha',
                    dependsOn: deepFreeze(['^build']),
                },
                turboFormat
            )
        ).to.deep.equal(['^build', 'test:compile']);
    });

    test('Gives the same result when rewritten again', () => {
        const params = { plan, staleTargets: new Set(['removed']), target: 'tsc' };
        const rewritten = rewriteDependsOn(
            { ...params, dependsOn: deepFreeze(['removed', 'build:_', 'prettier']) },
            turboFormat
        );

        expect(rewriteDependsOn({ ...params, dependsOn: rewritten }, turboFormat)).to.deep.equal(
            rewritten
        );
    });

    test('Keeps the type of the dependencies, adding the plain task names it generates', () => {
        const objectPlan = planLifecycle(
            { stages: { build: {} }, bindings: { tsc: 'build' } },
            objectFormat
        );
        const rewritten = rewriteDependsOn(
            {
                plan: objectPlan,
                staleTargets: new Set(),
                target: 'tsc',
                dependsOn: [{ target: 'build', dependencies: true }],
            },
            objectFormat
        );

        expectTypeOf(rewritten).toEqualTypeOf<(string | ObjectDependency)[]>();
        expect(rewritten).to.deep.equal([{ target: 'build', dependencies: true }, 'build:_']);
    });
});
