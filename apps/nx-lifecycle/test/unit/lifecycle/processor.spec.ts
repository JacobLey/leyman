import { expect } from '@leyman/expect';
import { suite, test } from 'mocha-chain';
import * as Processor from '#internal/lifecycle/processor.js';

/**
 * Ensure inputs are never modified.
 *
 * @param obj - value to freeze recursively
 * @returns the same value, frozen
 */
const deepFreeze = <T>(obj: T): T => {
    if (typeof obj === 'object' && obj !== null && !Object.isFrozen(obj)) {
        Object.freeze(obj);
        for (const value of Object.values(obj)) {
            deepFreeze(value);
        }
    }
    return obj;
};

const idempotentAssertion = ({
    params,
    expected,
}: {
    params: Parameters<typeof Processor.processNxAndProjectJsons>[0];
    expected: ReturnType<typeof Processor.processNxAndProjectJsons>;
}) => {
    const result = Processor.processNxAndProjectJsons(deepFreeze(params));
    expect(result).to.deep.equal(expected, 'Result is expected');

    const idempotentResult = Processor.processNxAndProjectJsons(
        deepFreeze({
            options: params.options,
            nxJson: result.processedNxJson,
            projectJsons: result.processedProjectJsons,
        })
    );

    expect(idempotentResult).to.deep.equal(expected, 'Result is idempotent');

    // Assert serialization order as well
    const stringifiedExpected = JSON.stringify(expected, null, 2);
    expect(JSON.stringify(result, null, 2)).to.deep.equal(
        stringifiedExpected,
        'Result attributes are in order provided'
    );

    expect(JSON.stringify(idempotentResult, null, 2)).to.equal(
        stringifiedExpected,
        'Idempotent result attributes are in order provided'
    );
};

suite('Processor', () => {
    suite('processNxAndProjectJsons', () => {
        test('Adds dependencies for standalone stage', () => {
            idempotentAssertion({
                params: {
                    options: {
                        stages: {
                            standalone: {},
                            second: {
                                dependsOn: ['standalone'],
                            },
                        },
                        bindings: {
                            withStage: 'standalone',
                            withStage2: 'standalone',
                        },
                    },
                    nxJson: {
                        foo: 'bar',
                        targetDefaults: {
                            unchanged: {},
                            alsoUnchanged: { dependsOn: [] },
                            withStage: {},
                        },
                    },
                    projectJsons: [
                        {
                            targets: {
                                withStage: {},
                            },
                        },
                        {
                            targets: {
                                withStage2: {
                                    dependsOn: ['some', 'other', 'tasks'],
                                },
                            },
                        },
                    ],
                },
                expected: {
                    processedNxJson: {
                        foo: 'bar',
                        targetDefaults: {
                            unchanged: {},
                            alsoUnchanged: { dependsOn: [] },
                            withStage: {
                                dependsOn: ['standalone:_'],
                            },
                            withStage2: {
                                dependsOn: ['standalone:_'],
                            },
                            'standalone:_': {
                                executor: 'nx:noop',
                                outputs: [],
                                configurations: { __lifecycle: {} },
                            },
                            standalone: {
                                executor: 'nx:noop',
                                outputs: [],
                                dependsOn: ['standalone:_', 'withStage', 'withStage2'],
                                configurations: { __lifecycle: {} },
                            },
                            'second:_': {
                                executor: 'nx:noop',
                                outputs: [],
                                dependsOn: ['standalone'],
                                configurations: { __lifecycle: {} },
                            },
                            second: {
                                executor: 'nx:noop',
                                outputs: [],
                                dependsOn: ['second:_'],
                                configurations: { __lifecycle: {} },
                            },
                        },
                    },
                    processedProjectJsons: [
                        {
                            targets: {
                                withStage: {},
                                'standalone:_': {},
                                standalone: {},
                                'second:_': {},
                                second: {},
                            },
                        },
                        {
                            targets: {
                                withStage2: {
                                    dependsOn: ['some', 'other', 'tasks', 'standalone:_'],
                                },
                                'standalone:_': {},
                                standalone: {},
                                'second:_': {},
                                second: {},
                            },
                        },
                    ],
                },
            });
        });

        test('Adds dependencies for stage with hooks', () => {
            idempotentAssertion({
                params: {
                    options: {
                        stages: {
                            firstStage: {
                                hooks: ['first', 'second'],
                                dependsOn: [
                                    {
                                        dependencies: true,
                                        target: 'some-other',
                                    },
                                ],
                            },
                            secondStage: {
                                hooks: ['only'],
                                dependsOn: ['firstStage'],
                            },
                        },
                        bindings: {
                            withStage1: 'firstStage:first',
                            withStage2: 'firstStage:second',
                            withSecondStage1: 'secondStage:only',
                        },
                    },
                    nxJson: {},
                    projectJsons: [{}],
                },
                expected: {
                    processedNxJson: {
                        targetDefaults: {
                            withStage1: {
                                dependsOn: ['firstStage:_'],
                            },
                            withStage2: {
                                dependsOn: ['firstStage:first'],
                            },
                            withSecondStage1: {
                                dependsOn: ['secondStage:_'],
                            },
                            'firstStage:_': {
                                executor: 'nx:noop',
                                outputs: [],
                                dependsOn: [
                                    {
                                        dependencies: true,
                                        target: 'some-other',
                                    },
                                ],
                                configurations: { __lifecycle: {} },
                            },
                            'firstStage:first': {
                                executor: 'nx:noop',
                                outputs: [],
                                dependsOn: ['firstStage:_', 'withStage1'],
                                configurations: { __lifecycle: {} },
                            },
                            'firstStage:second': {
                                executor: 'nx:noop',
                                outputs: [],
                                dependsOn: ['firstStage:first', 'withStage2'],
                                configurations: { __lifecycle: {} },
                            },
                            firstStage: {
                                executor: 'nx:noop',
                                outputs: [],
                                dependsOn: ['firstStage:second'],
                                configurations: { __lifecycle: {} },
                            },
                            'secondStage:_': {
                                executor: 'nx:noop',
                                outputs: [],
                                dependsOn: ['firstStage'],
                                configurations: { __lifecycle: {} },
                            },
                            'secondStage:only': {
                                executor: 'nx:noop',
                                outputs: [],
                                dependsOn: ['secondStage:_', 'withSecondStage1'],
                                configurations: { __lifecycle: {} },
                            },
                            secondStage: {
                                executor: 'nx:noop',
                                outputs: [],
                                dependsOn: ['secondStage:only'],
                                configurations: { __lifecycle: {} },
                            },
                        },
                    },
                    processedProjectJsons: [
                        {
                            targets: {
                                'firstStage:_': {},
                                'firstStage:first': {},
                                'firstStage:second': {},
                                firstStage: {},
                                'secondStage:_': {},
                                'secondStage:only': {},
                                secondStage: {},
                            },
                        },
                    ],
                },
            });
        });

        test('Removes old lifecycle targets', () => {
            idempotentAssertion({
                params: {
                    options: {
                        stages: {
                            newStage: {
                                hooks: ['newHook'],
                            },
                        },
                        bindings: {
                            myTarget: 'newStage:newHook',
                        },
                    },
                    nxJson: {
                        targetDefaults: {
                            ignoredTarget: {},
                            'oldStage:oldHook': {
                                configurations: {
                                    __lifecycle: {},
                                },
                            },
                            oldStage: {
                                configurations: {
                                    __lifecycle: {},
                                },
                                dependsOn: ['oldStage:oldHook', 'ignoredTarget'],
                            },
                        },
                    },
                    projectJsons: [
                        {
                            targets: {
                                ignoredTarget: {},
                                'oldStage:oldHook': {
                                    configurations: {},
                                },
                                oldStage: {
                                    dependsOn: ['ignored'],
                                },
                                myTarget: {
                                    dependsOn: ['ignoredTarget'],
                                },
                            },
                        },
                    ],
                },
                expected: {
                    processedNxJson: {
                        targetDefaults: {
                            ignoredTarget: {},
                            myTarget: {
                                dependsOn: ['newStage:_'],
                            },
                            'newStage:_': {
                                executor: 'nx:noop',
                                outputs: [],
                                configurations: {
                                    __lifecycle: {},
                                },
                            },
                            'newStage:newHook': {
                                executor: 'nx:noop',
                                outputs: [],
                                dependsOn: ['newStage:_', 'myTarget'],
                                configurations: {
                                    __lifecycle: {},
                                },
                            },
                            newStage: {
                                executor: 'nx:noop',
                                outputs: [],
                                dependsOn: ['newStage:newHook'],
                                configurations: {
                                    __lifecycle: {},
                                },
                            },
                        },
                    },
                    processedProjectJsons: [
                        {
                            targets: {
                                ignoredTarget: {},
                                myTarget: {
                                    dependsOn: ['ignoredTarget', 'newStage:_'],
                                },
                                'newStage:_': {},
                                'newStage:newHook': {},
                                newStage: {},
                            },
                        },
                    ],
                },
            });
        });

        suite('Does not add or remove extra fields', () => {
            test('Does not add targets', () => {
                idempotentAssertion({
                    params: {
                        options: {
                            stages: {},
                            bindings: {},
                        },
                        nxJson: {
                            foo: 'bar',
                        },
                        projectJsons: [
                            {
                                name: '<name>',
                            },
                        ],
                    },
                    expected: {
                        processedNxJson: {
                            foo: 'bar',
                        },
                        processedProjectJsons: [
                            {
                                name: '<name>',
                            },
                        ],
                    },
                });
            });

            test('Does not add dependsOn', () => {
                idempotentAssertion({
                    params: {
                        options: {
                            stages: {
                                standalone: {
                                    dependsOn: [],
                                },
                            },
                            bindings: {},
                        },
                        nxJson: {
                            foo: 'bar',
                            targetDefaults: {
                                myTarget: {},
                            },
                        },
                        projectJsons: [
                            {
                                targets: {
                                    otherTarget: {},
                                },
                            },
                        ],
                    },
                    expected: {
                        processedNxJson: {
                            foo: 'bar',
                            targetDefaults: {
                                myTarget: {},
                                'standalone:_': {
                                    executor: 'nx:noop',
                                    outputs: [],
                                    configurations: { __lifecycle: {} },
                                },
                                standalone: {
                                    executor: 'nx:noop',
                                    outputs: [],
                                    dependsOn: ['standalone:_'],
                                    configurations: { __lifecycle: {} },
                                },
                            },
                        },
                        processedProjectJsons: [
                            {
                                targets: {
                                    otherTarget: {},
                                    'standalone:_': {},
                                    standalone: {},
                                },
                            },
                        ],
                    },
                });
            });

            test('Does not remove targets', () => {
                idempotentAssertion({
                    params: {
                        options: {
                            stages: {},
                            bindings: {},
                        },
                        nxJson: {
                            foo: 'bar',
                            targetDefaults: {},
                        },
                        projectJsons: [
                            {
                                targets: {},
                            },
                        ],
                    },
                    expected: {
                        processedNxJson: {
                            foo: 'bar',
                            targetDefaults: {},
                        },
                        processedProjectJsons: [
                            {
                                targets: {},
                            },
                        ],
                    },
                });
            });

            test('Does not remove dependsOn', () => {
                idempotentAssertion({
                    params: {
                        options: {
                            stages: {
                                standalone: {},
                            },
                            bindings: {
                                withHook: 'standalone',
                            },
                        },
                        nxJson: {
                            foo: 'bar',
                            targetDefaults: {
                                someTarget: {
                                    executor: '<executor>',
                                    dependsOn: ['standalone:_'],
                                },
                                someOtherTarget: {
                                    configurations: {
                                        foo: { bar: true },
                                    },
                                },
                                withHook: {
                                    dependsOn: [],
                                },
                                withoutHook: {
                                    dependsOn: [],
                                },
                            },
                        },
                        projectJsons: [
                            {
                                targets: {
                                    someTarget: {
                                        dependsOn: [],
                                        configurations: {},
                                    },
                                    withHook: {},
                                    withoutHook: {
                                        executor: '<executor>',
                                        dependsOn: [],
                                    },
                                },
                            },
                        ],
                    },
                    expected: {
                        processedNxJson: {
                            foo: 'bar',
                            targetDefaults: {
                                someTarget: {
                                    executor: '<executor>',
                                    dependsOn: [],
                                },
                                someOtherTarget: {
                                    configurations: {
                                        foo: { bar: true },
                                    },
                                },
                                withHook: {
                                    dependsOn: ['standalone:_'],
                                },
                                withoutHook: {
                                    dependsOn: [],
                                },
                                'standalone:_': {
                                    executor: 'nx:noop',
                                    outputs: [],
                                    configurations: {
                                        __lifecycle: {},
                                    },
                                },
                                standalone: {
                                    executor: 'nx:noop',
                                    outputs: [],
                                    dependsOn: ['standalone:_', 'withHook'],
                                    configurations: {
                                        __lifecycle: {},
                                    },
                                },
                            },
                        },
                        processedProjectJsons: [
                            {
                                targets: {
                                    someTarget: {
                                        dependsOn: [],
                                        configurations: {},
                                    },
                                    withHook: {},
                                    withoutHook: {
                                        executor: '<executor>',
                                        dependsOn: [],
                                    },
                                    'standalone:_': {},
                                    standalone: {},
                                },
                            },
                        ],
                    },
                });
            });
        });

        suite('failure', () => {
            test('Overlap between stage and nx.json target', () => {
                expect(() => {
                    Processor.processNxAndProjectJsons(
                        deepFreeze({
                            options: {
                                stages: {
                                    overlap: {},
                                },
                                bindings: {},
                            },
                            nxJson: {
                                targetDefaults: {
                                    overlap: {},
                                },
                            },
                            projectJsons: [{}],
                        })
                    );
                }).to.throw('Overlap in lifecycle hook and target: overlap');
            });

            test('Overlap between stage and project.json target', () => {
                expect(() => {
                    Processor.processNxAndProjectJsons(
                        deepFreeze({
                            options: {
                                stages: {
                                    overlap: {},
                                },
                                bindings: {},
                            },
                            nxJson: {},
                            projectJsons: [{ targets: { overlap: { executor: '<executor>' } } }],
                        })
                    );
                }).to.throw('Overlap in lifecycle hook and project.json target: overlap');
                expect(() => {
                    Processor.processNxAndProjectJsons(
                        deepFreeze({
                            options: {
                                stages: {
                                    overlap: {},
                                },
                                bindings: {},
                            },
                            nxJson: {},
                            projectJsons: [{ targets: { overlap: { command: 'echo' } } }],
                        })
                    );
                }).to.throw('Overlap in lifecycle hook and project.json target: overlap');
            });

            test('Configuration of a stage in project.json, which writing would lose', () => {
                expect(() => {
                    Processor.processNxAndProjectJsons(
                        deepFreeze({
                            options: { stages: { build: {} }, bindings: {} },
                            nxJson: {},
                            projectJsons: [
                                { name: 'web', targets: { build: { dependsOn: ['codegen'] } } },
                            ],
                        })
                    );
                }).to.throw(
                    'Overlap in lifecycle hook and project.json target: build of web. Writing the lifecycle would replace it, so rename the target and bind it to a hook, or remove it'
                );
            });

            test('Stage depends on hook of another stage, as an object', () => {
                expect(() => {
                    Processor.processNxAndProjectJsons(
                        deepFreeze({
                            options: {
                                stages: {
                                    firstStage: {
                                        hooks: ['hookName'],
                                    },
                                    secondStage: {
                                        dependsOn: [
                                            { target: 'firstStage:hookName', dependencies: true },
                                        ],
                                    },
                                },
                                bindings: {},
                            },
                            nxJson: {},
                            projectJsons: [{}],
                        })
                    );
                }).to.throw(
                    'Lifecycle stage secondStage cannot depend on firstStage:hookName, which is internal to stage firstStage. Depend on firstStage instead'
                );
            });

            test('Stage depends on stale lifecycle target', () => {
                expect(() => {
                    Processor.processNxAndProjectJsons(
                        deepFreeze({
                            options: {
                                stages: {
                                    myStage: {
                                        dependsOn: ['^removedStage'],
                                    },
                                },
                                bindings: {},
                            },
                            nxJson: {
                                targetDefaults: {
                                    removedStage: {
                                        configurations: {
                                            __lifecycle: {},
                                        },
                                    },
                                },
                            },
                            projectJsons: [{}],
                        })
                    );
                }).to.throw(
                    'Lifecycle stage myStage cannot depend on ^removedStage, which is a stale lifecycle target in nx.json'
                );
            });
        });
    });
});
