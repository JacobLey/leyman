import { parse } from 'jsonc-parser';
import { expect } from '@leyman/expect';
import { planLifecycle } from 'lifecycle-planner';
import { suite, test } from 'mocha-chain';
import { TurboLifecycleError } from '#internal/lib/errors.js';
import {
    findStaleTasks,
    MARKER,
    parseTurboJson,
    processPackageTurboJson,
    processRootTurboJson,
    turboDependencyFormat,
    validateTaskDependencies,
    validateTurboNames,
} from '#internal/lib/turbo-json.js';

const plan = planLifecycle(
    {
        stages: {
            build: { dependsOn: ['^build'], hooks: ['pre', 'run'] },
            test: { dependsOn: ['build'] },
        },
        bindings: { codegen: 'build:pre', compile: 'build:run', unit: 'test' },
    },
    turboDependencyFormat
);

const generated = {
    'build:_': { description: `${MARKER} anchor of stage build`, dependsOn: ['^build'] },
    'build:pre': {
        description: `${MARKER} hook pre of stage build`,
        dependsOn: ['build:_', 'codegen'],
    },
    'build:run': {
        description: `${MARKER} hook run of stage build`,
        dependsOn: ['build:pre', 'compile'],
    },
    build: { description: `${MARKER} stage build`, dependsOn: ['build:run'] },
    'test:_': { description: `${MARKER} anchor of stage test`, dependsOn: ['build'] },
    test: { description: `${MARKER} stage test`, dependsOn: ['test:_', 'unit'] },
};

const boundTasks = {
    codegen: { dependsOn: ['build:_'] },
    compile: { dependsOn: ['build:pre'] },
    unit: { dependsOn: ['test:_'] },
};

const turboJson = (tasks: Record<string, unknown>): string =>
    `${JSON.stringify({ $schema: 'https://turborepo.dev/schema.json', tasks }, null, 2)}\n`;

const processRoot = (text: string): unknown => {
    const root = parseTurboJson('turbo.json', text);
    return parse(processRootTurboJson({ root, plan, staleTasks: findStaleTasks(root, plan) }));
};

const processPackage = (text: string, staleTasks: ReadonlySet<string> = new Set()): unknown =>
    parse(
        processPackageTurboJson({
            config: parseTurboJson('packages/a/turbo.json', text),
            plan,
            staleTasks,
        })
    );

suite('turbo-json', () => {
    suite('turboDependencyFormat', () => {
        test('Reads the task name of each form', () => {
            expect(
                ['build', '^build', 'web#build', '//#build', '@scope/web#build'].map(dependency =>
                    turboDependencyFormat.getTaskName(dependency)
                )
            ).to.deep.equal(['build', 'build', 'build', 'build', 'build']);
        });

        test('Labels a dependency as written', () => {
            expect(turboDependencyFormat.getLabel('web#build')).to.equal('web#build');
        });
    });

    suite('validateTurboNames', () => {
        test('Accepts plain names', () => {
            expect(() => {
                validateTurboNames(
                    {
                        stages: { build: { hooks: ['pre'] }, test: {} },
                        bindings: { tsc: 'build:pre' },
                    },
                    'lifecycle.json'
                );
            }).to.not.throw();
        });

        test("Rejects a stage, hook or binding with Turborepo's syntax", () => {
            expect(() => {
                validateTurboNames({ stages: { 'web#build': {} }, bindings: {} }, 'lifecycle.json');
            }).to.throw(
                TurboLifecycleError,
                'Invalid lifecycle.json: stage web#build has # or ^ in its name, which Turborepo reads as a package or dependency. Rename the stage'
            );
            expect(() => {
                validateTurboNames(
                    { stages: { build: { hooks: ['^pre'] } }, bindings: {} },
                    'lifecycle.json'
                );
            }).to.throw(
                TurboLifecycleError,
                'Invalid lifecycle.json: hook ^pre of stage build has # or ^ in its name, which Turborepo reads as a package or dependency. Rename the hook'
            );
            expect(() => {
                validateTurboNames(
                    { stages: {}, bindings: { 'web#tsc': 'build' } },
                    'lifecycle.json'
                );
            }).to.throw(
                TurboLifecycleError,
                'Invalid lifecycle.json: binding web#tsc names a package or dependency, not a task. Bind the plain task name tsc: a root web#tsc entry in turbo.json gets its hook automatically'
            );
            expect(() => {
                validateTurboNames({ stages: {}, bindings: { '^tsc': 'build' } }, 'lifecycle.json');
            })
                .to.throw(
                    TurboLifecycleError,
                    'Invalid lifecycle.json: binding ^tsc names a package or dependency, not a task. Bind the plain task name tsc: a root pkg#tsc entry in turbo.json gets its hook automatically'
                )
                .with.property('name', 'TurboLifecycleError');
        });
    });

    suite('parseTurboJson', () => {
        test('Reads a file without tasks', () => {
            expect(parseTurboJson('turbo.json', '{}'))
                .to.include({ extends: false })
                .and.deep.include({ tasks: {} });
        });

        test('Reads whether a package turbo.json extends another', () => {
            expect(
                parseTurboJson('packages/a/turbo.json', '{ "extends": ["//"] }').extends
            ).to.equal(true);
        });

        test('Rejects a dependsOn that is not a list of strings', () => {
            expect(() => parseTurboJson('turbo.json', turboJson({ build: { dependsOn: 'tsc' } })))
                .to.throw(TurboLifecycleError, 'turbo.json is not a valid turbo.json')
                .that.has.property('cause')
                .that.is.instanceOf(Error);
        });

        test('Rejects invalid JSONC', () => {
            expect(() => parseTurboJson('turbo.json', '{ "tasks": ')).to.throw(
                TurboLifecycleError,
                'Failed to parse turbo.json'
            );
        });
    });

    suite('processRootTurboJson', () => {
        test('Writes the lifecycle tasks, and an entry for each bound task', () => {
            expect(processRoot(turboJson({}))).to.deep.equal({
                $schema: 'https://turborepo.dev/schema.json',
                tasks: { ...boundTasks, ...generated },
            });
        });

        test('Leaves an up to date file as it was', () => {
            const text = turboJson({ lint: { outputs: [] }, ...boundTasks, ...generated });
            // However it is laid out
            const oneLine = JSON.stringify(JSON.parse(text));

            for (const unchanged of [text, oneLine]) {
                const root = parseTurboJson('turbo.json', unchanged);
                expect(processRootTurboJson({ root, plan, staleTasks: new Set() })).to.equal(
                    unchanged
                );
            }
        });

        test('Updates a generated task in place', () => {
            const text = turboJson({
                ...boundTasks,
                build: { description: `${MARKER} old`, dependsOn: [] },
                lint: {},
            });

            expect(Object.keys((processRoot(text) as { tasks: object }).tasks)).to.deep.equal([
                'codegen',
                'compile',
                'unit',
                'build',
                'lint',
                'build:_',
                'build:pre',
                'build:run',
                'test:_',
                'test',
            ]);
            expect(processRoot(text)).to.have.deep.nested.property('tasks.build', generated.build);
        });

        test('Removes stale tasks, and dependencies on them', () => {
            expect(
                processRoot(
                    turboJson({
                        'build:post': {
                            description: `${MARKER} hook post of stage build`,
                            dependsOn: [],
                        },
                        'web#build': { description: `${MARKER} copied by hand` },
                        lint: { dependsOn: ['build:post', '^lint'] },
                        clean: { dependsOn: ['build:post'] },
                        ...boundTasks,
                        ...generated,
                    })
                )
            ).to.deep.equal({
                $schema: 'https://turborepo.dev/schema.json',
                tasks: {
                    lint: { dependsOn: ['^lint'] },
                    clean: { dependsOn: [] },
                    ...boundTasks,
                    ...generated,
                },
            });
        });

        test('Adds the hook to a bound task, and drops lifecycle dependencies', () => {
            expect(
                processRoot(
                    turboJson({
                        compile: { dependsOn: ['build:_', '^compile'], outputs: ['dist/**'] },
                        'web#compile': { dependsOn: ['//#setup'] },
                        'web#unit': {},
                        lint: { dependsOn: ['build:pre', 'test'] },
                    })
                )
            ).to.deep.equal({
                $schema: 'https://turborepo.dev/schema.json',
                tasks: {
                    compile: { dependsOn: ['^compile', 'build:pre'], outputs: ['dist/**'] },
                    'web#compile': { dependsOn: ['//#setup', 'build:pre'] },
                    'web#unit': { dependsOn: ['test:_'] },
                    lint: { dependsOn: ['test'] },
                    codegen: boundTasks.codegen,
                    unit: boundTasks.unit,
                    ...generated,
                },
            });
        });

        test('Adds no dependsOn to an unbound task without one', () => {
            expect(processRoot(turboJson({ lint: { outputs: [] } }))).to.have.deep.nested.property(
                'tasks.lint',
                { outputs: [] }
            );
        });

        test('Replaces a stale task that is now bound', () => {
            const unboundPlan = planLifecycle(
                { stages: { unit: {} }, bindings: {} },
                turboDependencyFormat
            );
            const root = parseTurboJson(
                'turbo.json',
                processRootTurboJson({
                    root: parseTurboJson('turbo.json', turboJson({})),
                    plan: unboundPlan,
                    staleTasks: new Set(),
                })
            );

            expect(
                parse(processRootTurboJson({ root, plan, staleTasks: findStaleTasks(root, plan) }))
            ).to.have.deep.nested.property('tasks.unit', boundTasks.unit);
        });

        test('Rejects a task of the user named like a lifecycle task', () => {
            expect(() => processRoot(turboJson({ 'build:pre': { dependsOn: [] } }))).to.throw(
                TurboLifecycleError,
                'Task build:pre in turbo.json has the name of the hook pre of stage build'
            );
        });

        test('Rejects a package task named like a lifecycle task', () => {
            expect(() =>
                processRoot(turboJson({ 'web#build': { description: `${MARKER} stage build` } }))
            ).to.not.throw();
            expect(() => processRoot(turboJson({ 'web#test:_': {} }))).to.throw(
                TurboLifecycleError,
                'Task web#test:_ in turbo.json has the name of the anchor of stage test'
            );
        });

        test('Keeps comments', () => {
            const text = turboJson({ lint: {} }).replace('"lint"', '// Linters\n    "lint"');
            const root = parseTurboJson('turbo.json', text);

            expect(processRootTurboJson({ root, plan, staleTasks: new Set() })).to.contain(
                '// Linters'
            );
        });
    });

    suite('findStaleTasks', () => {
        test('Finds generated tasks the plan no longer has', () => {
            const root = parseTurboJson(
                'turbo.json',
                turboJson({
                    'lint:_': { description: `${MARKER} anchor of stage lint` },
                    lint: { description: 'Runs the linters' },
                    ...generated,
                })
            );

            expect(findStaleTasks(root, plan)).to.deep.equal(new Set(['lint:_']));
        });

        test('Rejects a task of the user with the marker', () => {
            const root = parseTurboJson(
                'turbo.json',
                turboJson({
                    lint: { description: `${MARKER} my linter`, outputs: [] },
                    ...generated,
                })
            );

            expect(() => findStaleTasks(root, plan)).to.throw(
                TurboLifecycleError,
                `Task lint in turbo.json has a description starting with "${MARKER}", which marks the tasks turbo-lifecycle generates, but has fields turbo-lifecycle doesn't write. Change its description`
            );
        });
    });

    suite('processPackageTurboJson', () => {
        test('Adds the hook to a bound task that sets its own dependsOn', () => {
            expect(
                processPackage(
                    turboJson({
                        compile: { dependsOn: ['^compile', 'build:_'] },
                        lint: { cache: false },
                    })
                )
            )
                .to.have.property('tasks')
                .that.deep.equals({
                    compile: { dependsOn: ['^compile', 'build:pre'] },
                    lint: { cache: false },
                });
        });

        test('Drops lifecycle and stale dependencies of other tasks', () => {
            expect(
                processPackage(
                    turboJson({ lint: { dependsOn: ['build:run', 'lint:_', 'build'] } }),
                    new Set(['lint:_'])
                )
            ).to.have.deep.nested.property('tasks.lint.dependsOn', ['build']);
        });

        test('Adds nothing to a task that extends the root dependsOn', () => {
            expect(
                processPackage(
                    turboJson({
                        unit: { dependsOn: ['$TURBO_EXTENDS$', 'build:_', 'lint:_', '^unit'] },
                    }),
                    new Set(['lint:_'])
                )
            ).to.have.deep.nested.property('tasks.unit.dependsOn', ['$TURBO_EXTENDS$', '^unit']);
        });

        test('Leaves an up to date file as it was', () => {
            const text = turboJson({ unit: { dependsOn: ['^unit', 'test:_'] } });

            expect(
                processPackageTurboJson({
                    plan,
                    config: parseTurboJson('packages/a/turbo.json', text),
                    staleTasks: new Set(),
                })
            ).to.equal(text);
        });

        test('Rejects a lifecycle task', () => {
            expect(() => processPackage(turboJson({ build: { dependsOn: ['tsc'] } }))).to.throw(
                TurboLifecycleError,
                'Task build in packages/a/turbo.json would replace the stage build'
            );
        });
    });

    suite('validateTaskDependencies', () => {
        const validate = (
            rootTasks: Record<string, unknown>,
            packageTasks: Record<string, unknown> = {}
        ): void => {
            const root = parseTurboJson('turbo.json', turboJson(rootTasks));
            validateTaskDependencies({
                root,
                plan,
                packageConfigs: [parseTurboJson('packages/a/turbo.json', turboJson(packageTasks))],
                staleTasks: findStaleTasks(root, plan),
            });
        };
        const stale = {
            'build:post': {
                description: `${MARKER} hook post of stage build`,
                dependsOn: ['build:run', 'bundle'],
            },
            'web#pack': { description: `${MARKER} copied by hand`, dependsOn: ['build:run'] },
        };

        test('Accepts what it wrote, for these bindings and the ones before', () => {
            validate(
                {
                    ...boundTasks,
                    ...generated,
                    ...stale,
                    bundle: { dependsOn: ['build:run'] },
                    'web#compile': { dependsOn: ['build:pre'] },
                    lint: { dependsOn: ['build', '^test'] },
                },
                {
                    bundle: { dependsOn: ['build:run'] },
                    unit: { dependsOn: ['$TURBO_EXTENDS$', 'test:_'] },
                }
            );
        });

        test('Refuses those written by hand, in every file', () => {
            expect(() => {
                validate(
                    {
                        ...boundTasks,
                        ...generated,
                        ...stale,
                        serve: { dependsOn: ['build:run'] },
                        'web#compile': { dependsOn: ['web#build:pre'] },
                    },
                    { serve: { dependsOn: ['$TURBO_EXTENDS$', '^build:post'] } }
                );
            }).to.throw(
                TurboLifecycleError,
                [
                    'Task serve in turbo.json depends on build:run, which is internal to stage build. Depend on build instead, or remove the entry',
                    'Task web#compile in turbo.json depends on web#build:pre, which is internal to stage build. Depend on web#build instead, or remove the entry',
                    'Task serve in packages/a/turbo.json depends on ^build:post, but build:post is no longer a stage or hook. Depend on a stage there is now, or remove the entry',
                ].join('\n')
            );
        });
    });
});
