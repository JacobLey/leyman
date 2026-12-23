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

type Params = Omit<Parameters<typeof Processor.processNxAndProjectJsons>[0], 'projectJsons'> & {
    projectJsons: readonly Processor.NamedProjectJson['projectJson'][];
};
type Processed = ReturnType<typeof Processor.processNxAndProjectJsons>;

/**
 * Process files, none of which may be modified. Projects are named `project-0` and so on, unless the file has a name.
 *
 * @param params - as `processNxAndProjectJsons` takes them, but for the names of projects
 * @returns the processed files
 */
const processJsons = (params: Params): Processed =>
    Processor.processNxAndProjectJsons(
        deepFreeze({
            ...params,
            projectJsons: params.projectJsons.map((projectJson, i) => ({
                name: projectJson.name ?? `project-${i}`,
                projectJson,
            })),
        })
    );

const idempotentAssertion = ({ params, expected }: { params: Params; expected: Processed }) => {
    const result = processJsons(params);
    expect(result).to.deep.equal(expected, 'Result is expected');

    const idempotentResult = processJsons({
        options: params.options,
        nxJson: result.processedNxJson,
        projectJsons: result.processedProjectJsons,
    });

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
                                    dependsOn: [],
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

        suite('Dependencies on hooks', () => {
            const stages = {
                build: { hooks: ['run', 'post'] },
                test: { hooks: ['run', 'report'], dependsOn: ['build'] },
            };
            const { processedNxJson: nxJson, processedProjectJsons: projectJsons } = processJsons({
                options: {
                    stages,
                    bindings: { compile: 'build:post', unit: 'test:run', bench: 'test:report' },
                },
                nxJson: { targetDefaults: { unit: {} } },
                projectJsons: [
                    {
                        name: 'web',
                        targets: {
                            compile: { dependsOn: ['codegen'] },
                            unit: { dependsOn: [] },
                            bench: { dependsOn: ['^compile'] },
                        },
                    },
                ],
            });

            test('Replaces its own when bindings change', () => {
                const { processedNxJson, processedProjectJsons } = processJsons({
                    options: {
                        // `test:report` is stale, and `bench` no longer bound
                        stages: { ...stages, test: { ...stages.test, hooks: ['run'] } },
                        bindings: { compile: 'build:run', unit: 'build:post' },
                    },
                    nxJson,
                    projectJsons,
                });

                expect(processedProjectJsons[0]!.targets).to.deep.include({
                    compile: { dependsOn: ['codegen', 'build:_'] },
                    unit: { dependsOn: ['build:run'] },
                    bench: { dependsOn: ['^compile'] },
                });
                expect(processedNxJson.targetDefaults).to.deep.include({
                    compile: { dependsOn: ['build:_'] },
                    unit: { dependsOn: ['build:run'] },
                    bench: { dependsOn: [] },
                });
            });

            test('Refuses those written by hand, in every target of every file', () => {
                expect(() =>
                    processJsons({
                        options: { stages, bindings: { compile: 'build:post' } },
                        nxJson: {
                            targetDefaults: {
                                serve: { dependsOn: ['build', 'build:run'] },
                            },
                        },
                        projectJsons: [
                            {
                                name: 'web',
                                targets: {
                                    // Its own, but in the wrong form, and of another stage
                                    compile: { dependsOn: ['build:run', '^build:run', 'test:_'] },
                                    preview: {
                                        dependsOn: [
                                            { target: 'build:post', projects: ['api'] },
                                            '^build',
                                        ],
                                    },
                                },
                            },
                            { targets: { serve: { dependsOn: ['build:run'] } } },
                        ],
                    })
                ).to.throw(
                    [
                        'Target serve of nx.json targetDefaults depends on build:run, which is internal to stage build. Depend on build instead, or remove the entry',
                        'Target compile of web depends on ^build:run, which is internal to stage build. Depend on ^build instead, or remove the entry',
                        'Target compile of web depends on test:_, which is internal to stage test. Depend on test instead, or remove the entry',
                        'Target preview of web depends on build:post, which is internal to stage build. Depend on build instead, or remove the entry',
                        'Target serve of project-1 depends on build:run, which is internal to stage build. Depend on build instead, or remove the entry',
                    ].join('\n')
                );
            });

            test('Refuses one added by hand to files it wrote', () => {
                const [web] = projectJsons;
                expect(() =>
                    processJsons({
                        nxJson,
                        options: { stages, bindings: { compile: 'build:post' } },
                        projectJsons: [
                            {
                                ...web,
                                targets: { ...web!.targets, serve: { dependsOn: ['build:run'] } },
                            },
                        ],
                    })
                ).to.throw(
                    'Target serve of web depends on build:run, which is internal to stage build'
                );
            });

            test('Refuses those on a stage or hook that is gone', () => {
                const [web] = projectJsons;
                expect(() =>
                    processJsons({
                        options: {
                            stages: { make: stages.build, test: { hooks: ['run'] } },
                            bindings: { compile: 'make:post', unit: 'test:run' },
                        },
                        // `lint` is in the `dependsOn` of a stage, after `build`, and isn't bound to anything
                        nxJson: processJsons({
                            options: {
                                stages: {
                                    ...stages,
                                    test: { ...stages.test, dependsOn: ['build', 'lint'] },
                                },
                                bindings: { compile: 'build:post', unit: 'test:run' },
                            },
                            nxJson,
                            projectJsons,
                        }).processedNxJson,
                        projectJsons: [
                            {
                                ...web,
                                targets: {
                                    ...web!.targets,
                                    serve: { dependsOn: ['build', '^build', 'test'] },
                                    preview: {
                                        dependsOn: [{ target: 'build', projects: ['api'] }],
                                    },
                                    lint: { dependsOn: ['build'] },
                                    publish: { dependsOn: ['test:report'] },
                                },
                            },
                        ],
                    })
                ).to.throw(
                    [
                        'Target serve of web depends on build, but build is no longer a stage or hook. Depend on a stage there is now, or remove the entry',
                        'Target serve of web depends on ^build, but build is no longer a stage or hook. Depend on a stage there is now, or remove the entry',
                        'Target preview of web depends on build, but build is no longer a stage or hook. Depend on a stage there is now, or remove the entry',
                        'Target lint of web depends on build, but build is no longer a stage or hook. Depend on a stage there is now, or remove the entry',
                        'Target publish of web depends on test:report, but test:report is no longer a stage or hook. Depend on a stage there is now, or remove the entry',
                    ].join('\n')
                );
            });
        });

        suite('failure', () => {
            test('Overlap between stage and nx.json target', () => {
                expect(() => {
                    processJsons({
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
                    });
                }).to.throw('Overlap in lifecycle hook and target: overlap');
            });

            test('Overlap between stage and project.json target', () => {
                expect(() => {
                    processJsons({
                        options: {
                            stages: {
                                overlap: {},
                            },
                            bindings: {},
                        },
                        nxJson: {},
                        projectJsons: [{ targets: { overlap: { executor: '<executor>' } } }],
                    });
                }).to.throw('Overlap in lifecycle hook and project.json target: overlap');
                expect(() => {
                    processJsons({
                        options: {
                            stages: {
                                overlap: {},
                            },
                            bindings: {},
                        },
                        nxJson: {},
                        projectJsons: [{ targets: { overlap: { command: 'echo' } } }],
                    });
                }).to.throw('Overlap in lifecycle hook and project.json target: overlap');
            });

            test('Configuration of a stage in project.json, which writing would lose', () => {
                expect(() => {
                    processJsons({
                        options: { stages: { build: {} }, bindings: {} },
                        nxJson: {},
                        projectJsons: [
                            { name: 'web', targets: { build: { dependsOn: ['codegen'] } } },
                        ],
                    });
                }).to.throw(
                    'Overlap in lifecycle hook and project.json target: build of web. Writing the lifecycle would replace it, so rename the target and bind it to a hook, or remove it'
                );
            });

            test('Stage depends on hook of another stage, as an object', () => {
                expect(() => {
                    processJsons({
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
                    });
                }).to.throw(
                    'Lifecycle stage secondStage cannot depend on firstStage:hookName, which is internal to stage firstStage. Depend on firstStage instead'
                );
            });

            test('Stage depends on stale lifecycle target', () => {
                expect(() => {
                    processJsons({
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
                    });
                }).to.throw(
                    'Lifecycle stage myStage cannot depend on ^removedStage, which is a stale lifecycle target in nx.json'
                );
            });
        });
    });
});
