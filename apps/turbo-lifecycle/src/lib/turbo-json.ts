import type {
    DependencyFormat,
    LifecycleConfig,
    LifecyclePlan,
    LifecycleTarget,
} from 'lifecycle-planner';
import type { TurboTask } from './schema.js';
import { isDeepStrictEqual } from 'node:util';
import {
    getInternalTargets,
    rewriteDependsOn,
    validateDroppedDependencies,
} from 'lifecycle-planner';
import { TurboLifecycleError } from './errors.js';
import { JsoncEditor, parseJsonc } from './jsonc.js';
import { turboJsonValidator } from './schema.js';

export type TurboPlan = LifecyclePlan<string>;

/**
 * Turborepo writes a dependency as `task`, `^task` for the packages a package depends on,
 * and `pkg#task` for one package (`//#task` for the workspace root).
 * Task keys in `turbo.json` use the same `pkg#task` form.
 */
export const turboDependencyFormat: DependencyFormat<string> = {
    getTaskName: dependency => dependency.replace(/^\^/v, '').replace(/^[^#]*#/v, ''),
    getLabel: dependency => dependency,
};

const { getTaskName } = turboDependencyFormat;

/**
 * `#` and `^` are Turborepo's syntax for a package (`pkg#task`) and for the packages a package depends on (`^task`).
 * A stage or hook with one in its name generates a task key that Turborepo reads as that syntax,
 * and a binding with one never matches the task name the root entries are keyed by.
 */
const TURBO_SYNTAX = /[#^]/v;

/**
 * Rejects stage, hook and binding names that Turborepo would read as package or dependency syntax.
 * Checked here rather than by the planner, since other task runners name tasks by other rules.
 *
 * @param config - stages and bindings
 * @param file - config file, for messages
 * @throws {TurboLifecycleError} naming the first entry with `#` or `^`, and what to use instead
 */
export const validateTurboNames = (
    { stages, bindings }: Pick<LifecycleConfig<string>, 'bindings' | 'stages'>,
    file: string
): void => {
    for (const [stageName, { hooks = [] }] of Object.entries(stages)) {
        if (TURBO_SYNTAX.test(stageName)) {
            throw new TurboLifecycleError(
                `Invalid ${file}: stage ${stageName} has # or ^ in its name, which Turborepo reads as a package or dependency. Rename the stage`
            );
        }
        for (const hook of hooks) {
            if (TURBO_SYNTAX.test(hook)) {
                throw new TurboLifecycleError(
                    `Invalid ${file}: hook ${hook} of stage ${stageName} has # or ^ in its name, which Turborepo reads as a package or dependency. Rename the hook`
                );
            }
        }
    }
    for (const taskName of Object.keys(bindings)) {
        if (TURBO_SYNTAX.test(taskName)) {
            const plainName = getTaskName(taskName);
            const entry = taskName.includes('#') ? taskName : `pkg#${plainName}`;
            throw new TurboLifecycleError(
                `Invalid ${file}: binding ${taskName} names a package or dependency, not a task. Bind the plain task name ${plainName}: a root ${entry} entry in turbo.json gets its hook automatically`
            );
        }
    }
};

/**
 * Inherits the dependencies the root `turbo.json` gives the task, in a package `turbo.json`.
 */
const TURBO_EXTENDS = '$TURBO_EXTENDS$';

/**
 * Every task turbo-lifecycle writes has a `description` starting with this,
 * the only field Turborepo accepts that doesn't change how the task runs.
 * A task with it that the plan no longer has is stale, and removed.
 */
export const MARKER = 'turbo-lifecycle:';

/**
 * The only fields of a task turbo-lifecycle writes.
 */
const GENERATED_FIELDS: ReadonlySet<string> = new Set(['description', 'dependsOn']);

/**
 * Where a lifecycle task comes from, for its marker and for error messages.
 *
 * @param target - lifecycle target
 * @returns which stage and hook generate the target
 */
const describeTarget = (target: LifecycleTarget<string>): string => {
    if (target.kind === 'anchor') {
        return `anchor of stage ${target.stage}`;
    }
    if (target.kind === 'base') {
        return `stage ${target.stage}`;
    }
    return `hook ${target.name.slice(target.stage.length + 1)} of stage ${target.stage}`;
};

const hasMarker = (task: TurboTask): boolean => task.description?.startsWith(MARKER) ?? false;

/**
 * Whether turbo-lifecycle wrote the task: it has the marker, and no field turbo-lifecycle doesn't write,
 * so removing or replacing it loses nothing of the user's.
 *
 * @param task - task definition
 * @returns true if generated
 */
const isGenerated = (task: TurboTask): boolean =>
    hasMarker(task) && Object.keys(task).every(field => GENERATED_FIELDS.has(field));

/**
 * A `turbo.json` or `turbo.jsonc`, as read.
 */
export interface TurboConfigFile {
    /**
     * File name relative to the workspace root, for messages.
     */
    readonly file: string;
    readonly text: string;
    /**
     * Whether it has `extends`, which only a package's `turbo.json` has.
     */
    readonly extends: boolean;
    readonly tasks: Readonly<Record<string, TurboTask>>;
}

/**
 * Parses a `turbo.json`, checking only the fields turbo-lifecycle reads.
 *
 * @param file - file name relative to the workspace root, for messages
 * @param text - file content
 * @returns the file with its tasks
 * @throws {TurboLifecycleError} if it isn't JSONC, or `tasks` isn't an object of tasks with lists of strings as `dependsOn`
 */
export const parseTurboJson = (file: string, text: string): TurboConfigFile => {
    const data = parseJsonc(text, file);
    try {
        turboJsonValidator.assert(data);
    } catch (err) {
        throw new TurboLifecycleError(
            `${file} is not a valid turbo.json: extends must be a list of strings, and each task an object with a string description and a list of strings as dependsOn`,
            { cause: err }
        );
    }
    return { file, text, extends: data.extends !== undefined, tasks: data.tasks ?? {} };
};

/**
 * Tasks with the marker that the plan no longer generates, such as the hooks of a renamed stage.
 *
 * @param root - root `turbo.json`
 * @param plan - lifecycle plan
 * @returns task keys
 * @throws {TurboLifecycleError} if a task of the user's has the marker, which would make it look generated
 */
export const findStaleTasks = (root: TurboConfigFile, plan: TurboPlan): Set<string> => {
    for (const [key, task] of Object.entries(root.tasks)) {
        if (hasMarker(task) && !isGenerated(task)) {
            throw new TurboLifecycleError(
                `Task ${key} in ${root.file} has a description starting with "${MARKER}", which marks the tasks turbo-lifecycle generates, but has fields turbo-lifecycle doesn't write. Change its description`
            );
        }
    }
    return new Set(
        Object.entries(root.tasks)
            .filter(([key, task]) => isGenerated(task) && !plan.lifecycleTargets.has(key))
            .map(([key]) => key)
    );
};

/**
 * Rejects dependencies of the user's that writing the lifecycle would drop: on an anchor or hook, or on a stale task.
 *
 * @param params - required
 * @param params.root - root `turbo.json`
 * @param params.packageConfigs - the `turbo.json` of each package that has one
 * @param params.plan - stages and bound tasks, from `planLifecycle`
 * @param params.staleTasks - generated tasks the plan no longer has
 * @throws {TurboLifecycleError} naming each such dependency, its task and file
 */
export const validateTaskDependencies = ({
    root,
    packageConfigs,
    plan,
    staleTasks,
}: {
    readonly root: TurboConfigFile;
    readonly packageConfigs: readonly TurboConfigFile[];
    readonly plan: TurboPlan;
    readonly staleTasks: ReadonlySet<string>;
}): void => {
    const rootTasks = Object.entries(root.tasks);
    try {
        validateDroppedDependencies(
            {
                plan,
                staleTargets: staleTasks,
                generated: Object.fromEntries(
                    rootTasks
                        .filter(([, task]) => isGenerated(task))
                        .map(([key, { dependsOn = [] }]) => [key, dependsOn])
                ),
                targets: [
                    { file: root.file, tasks: rootTasks.filter(([, task]) => !isGenerated(task)) },
                    ...packageConfigs.map(({ file, tasks }) => ({
                        file,
                        tasks: Object.entries(tasks),
                    })),
                ].flatMap(({ file, tasks }) =>
                    tasks.map(([key, { dependsOn = [] }]) => ({
                        dependsOn,
                        name: getTaskName(key),
                        label: `Task ${key} in ${file}`,
                    }))
                ),
            },
            turboDependencyFormat
        );
    } catch (err) {
        throw new TurboLifecycleError((err as Error).message, { cause: err });
    }
};

/**
 * What turbo-lifecycle writes for a lifecycle target: its own dependencies, then every task bound to it,
 * so it waits for them.
 *
 * @param plan - lifecycle plan
 * @param target - lifecycle target
 * @returns the task definition
 */
const generateTask = (
    plan: TurboPlan,
    target: LifecycleTarget<string>
): { description: string; dependsOn: string[] } => ({
    description: `${MARKER} ${describeTarget(target)}`,
    dependsOn: [
        ...target.dependsOn,
        ...plan.boundTargets
            .entries()
            .filter(([, { name }]) => name === target.name)
            .map(([boundTask]) => boundTask),
    ],
});

/**
 * Writes the lifecycle tasks into the root `turbo.json`, and rewrites the `dependsOn` of every other task.
 *
 * Generated tasks are updated where they are, and added at the end of `tasks`, after any bound task that had no entry.
 * A bound task gets the hook before its own, including a `pkg#task` entry,
 * since Turborepo uses it instead of the `task` entry for that package.
 *
 * @param params - required
 * @param params.root - the `turbo.json` at the workspace root, as read
 * @param params.plan - stages and bound tasks, from `planLifecycle`
 * @param params.staleTasks - stale generated tasks, which are removed
 * @returns new file content, the same text when nothing changed
 * @throws {TurboLifecycleError} if a task of the user's has the name of a lifecycle task
 */
export const processRootTurboJson = ({
    root,
    plan,
    staleTasks,
}: {
    readonly root: TurboConfigFile;
    readonly plan: TurboPlan;
    readonly staleTasks: ReadonlySet<string>;
}): string => {
    const editor = new JsoncEditor(root.text);

    for (const [key, task] of Object.entries(root.tasks)) {
        const taskName = getTaskName(key);
        const lifecycleTarget = plan.lifecycleTargets.get(taskName);
        if (staleTasks.has(key)) {
            editor.set(['tasks', key], undefined);
        } else if (lifecycleTarget) {
            // A generated `pkg#task` entry is stale (findStaleTasks), so only a task of the user's gets here
            if (!isGenerated(task)) {
                throw new TurboLifecycleError(
                    `Task ${key} in ${root.file} has the name of the ${describeTarget(lifecycleTarget)}, which turbo-lifecycle generates. Rename the task, or bind it to the stage instead`
                );
            }
        } else {
            const dependsOn = rewriteDependsOn(
                {
                    plan,
                    staleTargets: staleTasks,
                    target: taskName,
                    dependsOn: task.dependsOn ?? [],
                },
                turboDependencyFormat
            );
            if (!task.dependsOn) {
                // Only a bound task gains a dependsOn: an empty one would change the file for nothing
                if (dependsOn.length > 0) {
                    editor.set(['tasks', key, 'dependsOn'], dependsOn);
                }
            } else if (!isDeepStrictEqual(task.dependsOn, dependsOn)) {
                editor.setList(['tasks', key, 'dependsOn'], task.dependsOn, dependsOn);
            }
        }
    }

    for (const [taskName, { previousHook }] of plan.boundTargets) {
        // A stale entry was just removed, e.g. a stage that became a bound task
        if (!Object.hasOwn(root.tasks, taskName) || staleTasks.has(taskName)) {
            editor.set(['tasks', taskName], { dependsOn: [previousHook] });
        }
    }

    for (const [taskName, target] of plan.lifecycleTargets) {
        const generated = generateTask(plan, target);
        if (!isDeepStrictEqual(root.tasks[taskName], generated)) {
            editor.set(['tasks', taskName], generated);
        }
    }

    return editor.text;
};

/**
 * Rewrites the `dependsOn` of the tasks in a package `turbo.json`.
 *
 * A `dependsOn` there replaces the root's, so lifecycle and stale tasks are dropped from it,
 * and a bound task gets the hook before its own.
 * Not when it starts from the root's list with `$TURBO_EXTENDS$`, which already has the hook.
 *
 * @param params - required
 * @param params.config - the `turbo.json` of a package, as read
 * @param params.plan - stages and bound tasks, from `planLifecycle`
 * @param params.staleTasks - generated tasks the plan no longer has
 * @returns new file content, the same text when nothing changed
 * @throws {TurboLifecycleError} if a task has the name of a lifecycle task
 */
export const processPackageTurboJson = ({
    config,
    plan,
    staleTasks,
}: {
    readonly config: TurboConfigFile;
    readonly plan: TurboPlan;
    readonly staleTasks: ReadonlySet<string>;
}): string => {
    const editor = new JsoncEditor(config.text);
    const internalTasks = getInternalTargets(plan);

    for (const [taskName, task] of Object.entries(config.tasks)) {
        const lifecycleTarget = plan.lifecycleTargets.get(taskName);
        if (lifecycleTarget) {
            throw new TurboLifecycleError(
                `Task ${taskName} in ${config.file} would replace the ${describeTarget(lifecycleTarget)}, which turbo-lifecycle writes to the root turbo.json. Remove it, or bind a task of your own to the stage instead`
            );
        }
        if (!task.dependsOn) {
            continue;
        }
        const dependsOn = task.dependsOn.includes(TURBO_EXTENDS)
            ? task.dependsOn.filter(dependency => {
                  const dependencyName = getTaskName(dependency);
                  return !internalTasks.has(dependencyName) && !staleTasks.has(dependencyName);
              })
            : rewriteDependsOn(
                  { plan, staleTargets: staleTasks, target: taskName, dependsOn: task.dependsOn },
                  turboDependencyFormat
              );
        if (!isDeepStrictEqual(task.dependsOn, dependsOn)) {
            editor.setList(['tasks', taskName, 'dependsOn'], task.dependsOn, dependsOn);
        }
    }

    return editor.text;
};
