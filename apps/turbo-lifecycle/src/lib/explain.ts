import type { LifecycleExplanation, LifecycleView } from 'lifecycle-planner';
import type { DryRunTask } from './schema.js';
import { explainLifecycle, getStageNames } from 'lifecycle-planner';
import { TurboLifecycleError } from './errors.js';
import { findOutdatedFiles, loadLifecycle, outdatedFilesError } from './lifecycle.js';
import { turboDryRunValidator } from './schema.js';
import { runTurboJson } from './turbo.js';

export interface ExplainOptions {
    /**
     * Workspace root, where `turbo.json` is.
     */
    readonly cwd: string;
    /**
     * Config file with `stages` and `bindings`, relative to `cwd`.
     */
    readonly configFile: string;
    /**
     * Name of the package to explain.
     */
    readonly package: string;
    /**
     * Only explain this stage, and the stages it runs after.
     */
    readonly stage?: string | undefined;
}

/**
 * The `command` a dry run prints for a task that runs nothing in the package:
 * one without a script, or whose command is opted out.
 * See https://github.com/vercel/turborepo/blob/c5ec6b7daecd18283bd3a931ff297f4dafcf3b71/crates/turborepo-run-summary/src/task_factory.rs#L262-L284
 */
const NO_COMMAND: ReadonlySet<string> = new Set(['<NONEXISTENT>', '<OPT OUT>']);

/**
 * A package's lifecycle, read from Turborepo's dry run of its stages.
 * The dry run has every task the stages run, in the package and upstream, with the dependencies Turborepo resolved
 * after merging the package's `turbo.json`.
 *
 * @param name - name of the package
 * @param tasks - tasks of the dry run, by `taskId`
 * @returns view for the planner
 */
export const viewDryRun = (
    name: string,
    tasks: ReadonlyMap<string, DryRunTask>
): LifecycleView<string> => {
    // Every task explained runs in the dry run: a stage runs its anchor and hooks, and each hook its bound tasks.
    // The files are up to date, so no package `turbo.json` replaces that wiring.
    const getTask = (taskId: string): DryRunTask => tasks.get(taskId)!;
    const ownTask = (task: string): DryRunTask => getTask(`${name}#${task}`);

    return {
        project: name,
        getLocalTask: dependency =>
            dependency.startsWith('^') || dependency.includes('#') ? undefined : dependency,
        explainStageDependency: (dependency, stage) => {
            if (!dependency.startsWith('^')) {
                return { label: dependency };
            }
            const task = dependency.slice(1);
            return {
                label: dependency,
                upstream: ownTask(`${stage}:_`)
                    .dependencies.map(taskId => getTask(taskId))
                    .filter(upstream => upstream.task === task && upstream.package !== name)
                    .map(upstream => upstream.package),
            };
        },
        explainBoundTarget: (target, { previousHook }) => {
            const { command, dependencies } = ownTask(target);
            if (NO_COMMAND.has(command)) {
                return null;
            }
            return dependencies
                .map(taskId => getTask(taskId))
                .filter(
                    dependency => dependency.package !== name || dependency.task !== previousHook
                )
                .map(dependency => ({
                    // As a dependency is written in `turbo.json`: `task` in the same package, `pkg#task` in another
                    label: dependency.package === name ? dependency.task : dependency.taskId,
                }));
        },
    };
};

/**
 * Describes what Turborepo runs, and in which order, for the stages of one package.
 *
 * Reads Turborepo's own dry run of the stages, so bound tasks, their other dependencies and the upstream packages
 * of a `^` dependency are what `turbo run` resolves, including any package `turbo.json`.
 * A bound task without a script in the package runs nothing, so it is left out.
 *
 * @param options - the workspace, package and stage
 * @returns stages in run order
 * @rejects {TurboLifecycleError} if the config is invalid, the files are out of date, or the package or stage doesn't exist
 */
export const explainPackage = async (options: ExplainOptions): Promise<LifecycleExplanation> => {
    const loaded = await loadLifecycle(options);
    const stageNames = getStageNames(loaded.plan);
    if (options.stage !== undefined && !stageNames.includes(options.stage)) {
        throw new TurboLifecycleError(
            `Stage ${options.stage} not found. Stages: ${stageNames.join(', ')}`
        );
    }

    // Turborepo runs what the files say, which only matches the config once they are written
    const { packages, outdated } = await findOutdatedFiles(loaded);
    if (outdated.length > 0) {
        throw outdatedFilesError(loaded.configFile, outdated, 'turbo-lifecycle --write');
    }
    if (packages.every(({ name }) => name !== options.package)) {
        throw new TurboLifecycleError(`Package ${options.package} not found`);
    }

    const dryRun = await runTurboJson(
        loaded.root,
        [
            'run',
            ...(options.stage === undefined ? stageNames : [options.stage]),
            `--filter=${options.package}`,
            '--dry=json',
        ],
        turboDryRunValidator
    );

    const tasks = new Map(dryRun.tasks.map(task => [task.taskId, task]));
    return explainLifecycle({
        plan: loaded.plan,
        view: viewDryRun(options.package, tasks),
        stage: options.stage,
    });
};
