import type { DependencyFormat, LifecycleConfig, LifecyclePlan } from './types.js';
import { suggestStage } from './suggest.js';

/**
 * Anchors and hooks only order the targets of their own stage, so nothing outside the lifecycle depends on them.
 *
 * @param plan - lifecycle targets
 * @param name - name of a target
 * @returns whether the target is an anchor or a hook
 */
const isInternalTarget = (plan: LifecyclePlan<unknown>, name: string): boolean => {
    const kind = plan.lifecycleTargets.get(name)?.kind;
    return kind === 'anchor' || kind === 'hook';
};

/**
 * The anchor and hook targets of every stage, which only the lifecycle may depend on.
 * The `stage` targets are not included: anything may depend on a stage.
 *
 * @param plan - lifecycle targets
 * @returns names of the anchor and hook targets
 */
export const getInternalTargets = (plan: LifecyclePlan<unknown>): Set<string> =>
    new Set(plan.lifecycleTargets.keys().filter(name => isInternalTarget(plan, name)));

/**
 * Rejects a stage that depends on a stale lifecycle target:
 * one an earlier configuration generated, which the task runner's config still holds.
 * Writing the new targets removes it, so the stage would depend on nothing.
 *
 * @param params - required
 * @param params.stages - stages, as configured
 * @param params.staleTargets - names of the stale lifecycle targets
 * @param params.configFile - file that holds the stale targets, for the error message, e.g. `nx.json`
 * @param format - how to read the task runner's dependencies
 * @throws {Error} if a stage depends on a stale target
 */
export const validateStaleDependencies = <Dependency>(
    {
        stages,
        staleTargets,
        configFile,
    }: {
        readonly stages: LifecycleConfig<NoInfer<Dependency>>['stages'];
        readonly staleTargets: ReadonlySet<string>;
        readonly configFile: string;
    },
    { getLabel, getTaskName }: DependencyFormat<Dependency>
): void => {
    for (const [stageName, { dependsOn }] of Object.entries(stages)) {
        if (!dependsOn) {
            continue;
        }
        for (const dependency of dependsOn) {
            if (staleTargets.has(getTaskName(dependency))) {
                throw new Error(
                    `Lifecycle stage ${stageName} cannot depend on ${getLabel(dependency)}, which is a stale lifecycle target in ${configFile}`
                );
            }
        }
    }
};

/**
 * The dependencies a target ends up with once the lifecycle is written.
 *
 * Drops every dependency on an anchor or hook, which the lifecycle wires itself,
 * and on a stale lifecycle target, which writing removes.
 * Then a bound target gets the hook before its own, so it runs in its hook.
 * Rewriting a target twice gives the same result.
 *
 * @param params - required
 * @param params.plan - lifecycle targets and bound targets
 * @param params.staleTargets - names of stale lifecycle targets
 * @param params.target - name of the target the dependencies belong to
 * @param params.dependsOn - dependencies of the target, as configured
 * @param format - how to read the task runner's dependencies
 * @returns the dependencies in the order given, then the hook before its own for a bound target
 */
export const rewriteDependsOn = <Dependency>(
    {
        plan,
        staleTargets,
        target,
        dependsOn,
    }: {
        readonly plan: LifecyclePlan<NoInfer<Dependency>>;
        readonly staleTargets: ReadonlySet<string>;
        readonly target: string;
        readonly dependsOn: readonly NoInfer<Dependency>[];
    },
    { getTaskName }: DependencyFormat<Dependency>
): (string | Dependency)[] => {
    const rewritten: (string | Dependency)[] = dependsOn.filter(dependency => {
        const taskName = getTaskName(dependency);
        return !isInternalTarget(plan, taskName) && !staleTargets.has(taskName);
    });
    const boundTarget = plan.boundTargets.get(target);
    if (boundTarget) {
        rewritten.push(boundTarget.previousHook);
    }
    return rewritten;
};

/**
 * The hook that each target an earlier configuration bound was given to depend on. A generated hook depends on the hook
 * before it, and then on the targets bound to it. An anchor depends on what its stage does, and nothing is bound to one.
 *
 * @param generated - dependencies of the generated targets the task runner's config holds
 * @param format - how to read the task runner's dependencies
 * @returns the dependency as it was written, by the name of the bound target
 */
const findGeneratedDependencies = <Dependency>(
    generated: Readonly<Record<string, readonly Dependency[]>>,
    { getLabel }: DependencyFormat<Dependency>
): Map<string, Dependency> => {
    const dependencies = new Map<string, Dependency>();
    for (const [name, [previousHook, ...boundTargets]] of Object.entries(generated)) {
        if (!name.endsWith(':_')) {
            for (const boundTarget of boundTargets) {
                dependencies.set(getLabel(boundTarget), previousHook!);
            }
        }
    }
    return dependencies;
};

/**
 * Rejects dependencies of the user's that `rewriteDependsOn` would drop: on an anchor or hook, or on a stale lifecycle
 * target. Their target would run without what it was told to wait for.
 *
 * Those that the lifecycle generated, for these bindings or the ones before, are accepted, as rewriting replaces them.
 *
 * @param params - required
 * @param params.plan - lifecycle targets and bound targets
 * @param params.staleTargets - names of stale lifecycle targets
 * @param params.generated - dependencies of every generated target the task runner's config holds, stale ones too, by name
 * @param params.targets - every other target, with its name, its dependencies as configured, and a label for the error
 * message, e.g. `Task lint in turbo.json`. Lifecycle targets among them are skipped
 * @param format - how to read the task runner's dependencies
 * @throws {Error} naming each such dependency and its target
 */
export const validateDroppedDependencies = <Dependency>(
    {
        plan,
        staleTargets,
        generated,
        targets,
    }: {
        readonly plan: LifecyclePlan<NoInfer<Dependency>>;
        readonly staleTargets: ReadonlySet<string>;
        readonly generated: Readonly<Record<string, readonly NoInfer<Dependency>[]>>;
        readonly targets: readonly {
            readonly name: string;
            readonly label: string;
            readonly dependsOn: readonly NoInfer<Dependency>[];
        }[];
    },
    format: DependencyFormat<Dependency>
): void => {
    const generatedDependencies = findGeneratedDependencies(generated, format);

    // Why rewriting would drop a dependency, and what to do about it
    const findProblem = (dependency: Dependency): string | null => {
        const taskName = format.getTaskName(dependency);
        if (staleTargets.has(taskName)) {
            return `but ${taskName} is no longer a stage or hook. Depend on a stage there is now`;
        }
        const target = plan.lifecycleTargets.get(taskName);
        if (!target || target.kind === 'base') {
            return null;
        }
        const suggested = suggestStage({
            taskName,
            label: format.getLabel(dependency),
            stage: target.stage,
        });
        return `which is internal to stage ${target.stage}. Depend on ${suggested} instead`;
    };

    const errors = targets
        .filter(({ name }) => !plan.lifecycleTargets.has(name) && !Object.hasOwn(generated, name))
        .flatMap(({ name, label, dependsOn }) =>
            dependsOn
                .filter(
                    dependency =>
                        dependency !== plan.boundTargets.get(name)?.previousHook &&
                        dependency !== generatedDependencies.get(name)
                )
                .flatMap(dependency => {
                    const problem = findProblem(dependency);
                    return problem === null
                        ? []
                        : `${label} depends on ${format.getLabel(dependency)}, ${problem}, or remove the entry`;
                })
        );
    if (errors.length > 0) {
        throw new Error(errors.join('\n'));
    }
};
