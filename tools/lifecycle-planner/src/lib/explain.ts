import type { AnchorTarget, BoundLifecycleTarget, LifecyclePlan } from './types.js';

/**
 * A dependency of a stage or bound target, as the backend renders it.
 */
export interface DependencyExplanation {
    /**
     * Dependency as the task runner writes it, e.g. `prepare`, `^build`, `my-server:build` or `web#build`.
     */
    readonly label: string;
    /**
     * For a dependency on the packages a package depends on (`^build`), the upstream packages it runs the task of.
     */
    readonly upstream?: readonly string[];
}

/**
 * A bound target that the package runs.
 */
export interface BoundTargetExplanation {
    readonly name: string;
    /**
     * Dependencies besides the hook the target is bound after.
     */
    readonly dependsOn: readonly DependencyExplanation[];
}

export interface HookExplanation {
    readonly name: string;
    /**
     * Bound targets the package runs, in the order of the bindings.
     */
    readonly targets: readonly BoundTargetExplanation[];
}

export interface StageExplanation {
    readonly name: string;
    readonly dependsOn: readonly DependencyExplanation[];
    /**
     * Hooks in order. A stage without hooks has a single entry, the stage itself.
     */
    readonly hooks: readonly HookExplanation[];
    readonly hasHooks: boolean;
}

export interface LifecycleExplanation {
    /**
     * Name of the package (or Nx project) explained.
     */
    readonly project: string;
    /**
     * Stages in the order they run, each after the stages it depends on.
     */
    readonly stages: readonly StageExplanation[];
}

/**
 * What a backend knows about one package from its task runner's graph, which the explanation is built from.
 *
 * @template Dependency - entry of the task runner's `dependsOn`
 */
export interface LifecycleView<Dependency> {
    /**
     * Name of the package (or Nx project).
     */
    readonly project: string;
    /**
     * The task a dependency runs in the same package, or `undefined` for one that runs in other packages,
     * e.g. `build` for `build`, and `undefined` for `^build`. A stage runs after the stages it depends on this way.
     */
    readonly getLocalTask: (dependency: Dependency) => string | undefined;
    /**
     * Explains a dependency of a stage, including the upstream packages a `^` dependency runs.
     */
    readonly explainStageDependency: (
        dependency: Dependency,
        stage: string
    ) => DependencyExplanation;
    /**
     * Dependencies of a bound target besides `hook.previousHook`, or `null` when the package doesn't run the target.
     */
    readonly explainBoundTarget: (
        target: string,
        hook: BoundLifecycleTarget
    ) => readonly DependencyExplanation[] | null;
}

/**
 * Stages run after the stages of the same package they depend on.
 * Otherwise, they keep the order they are declared in.
 *
 * @param stageNames - every stage, in the order declared
 * @param stageDependencies - stages each stage depends on in the same package
 * @param stage - only order this stage, and the stages it depends on
 * @returns stage names in run order
 */
const orderStages = (
    stageNames: readonly string[],
    stageDependencies: ReadonlyMap<string, readonly string[]>,
    stage: string | undefined
): string[] => {
    const ordered: string[] = [];
    const visited = new Set<string>();

    const visit = (name: string): void => {
        // Task runners reject circular dependencies, so a revisit is already ordered
        if (visited.has(name)) {
            return;
        }
        visited.add(name);
        for (const dependency of stageDependencies.get(name)!) {
            visit(dependency);
        }
        ordered.push(name);
    };

    const roots = stage === undefined ? stageNames : [stage];
    for (const name of roots) {
        visit(name);
    }

    return ordered;
};

/**
 * Stages of a plan, in the order they are declared.
 *
 * @param plan - from `planLifecycle`
 * @returns names of the `stage` targets
 */
export const getStageNames = (plan: LifecyclePlan<unknown>): string[] =>
    plan.lifecycleTargets
        .values()
        .filter(target => target.kind === 'base')
        .map(target => target.name)
        .toArray();

/**
 * Describes what runs, and in which order, for the stages of one package.
 *
 * Stage dependencies come from the plan. Which bound targets the package runs, their other dependencies,
 * and the upstream packages of a `^` dependency come from the backend's view of the task runner's graph.
 *
 * @param params - required
 * @param params.plan - lifecycle targets and bindings
 * @param params.view - the package, as the task runner resolves it
 * @param [params.stage] - only explain this stage, and the stages it runs after
 * @returns stages in run order
 * @throws {Error} when the stage does not exist
 */
export const explainLifecycle = <Dependency>({
    plan,
    view,
    stage,
}: {
    readonly plan: LifecyclePlan<Dependency>;
    readonly view: LifecycleView<NoInfer<Dependency>>;
    readonly stage?: string | undefined;
}): LifecycleExplanation => {
    const stageNames = getStageNames(plan);
    if (stage !== undefined && !stageNames.includes(stage)) {
        throw new Error(`Stage ${stage} not found. Stages: ${stageNames.join(', ')}`);
    }

    // Every stage has an anchor, which holds the stage's dependencies
    const anchorOf = (stageName: string): readonly Dependency[] =>
        (plan.lifecycleTargets.get(`${stageName}:_`) as AnchorTarget<Dependency>).dependsOn;

    const stageDependencies = new Map(
        stageNames.map(stageName => [
            stageName,
            anchorOf(stageName)
                .map(dependency => view.getLocalTask(dependency))
                .filter((task): task is string => task !== undefined && stageNames.includes(task)),
        ])
    );

    const stages = orderStages(stageNames, stageDependencies, stage).map(
        (stageName): StageExplanation => {
            const base = plan.lifecycleTargets.get(stageName)!;
            const hookTargets = plan.lifecycleTargets
                .values()
                .filter(
                    (target): target is BoundLifecycleTarget =>
                        target.stage === stageName &&
                        (target.kind === 'hook' || (target.kind === 'base' && !target.hasHooks))
                )
                .toArray();

            return {
                name: stageName,
                dependsOn: anchorOf(stageName).map(dependency =>
                    view.explainStageDependency(dependency, stageName)
                ),
                hooks: hookTargets.map(hook => ({
                    name: hook.name,
                    targets: plan.boundTargets
                        .entries()
                        .filter(([, lifecycleTarget]) => lifecycleTarget.name === hook.name)
                        .flatMap(([targetName]) => {
                            const dependsOn = view.explainBoundTarget(targetName, hook);
                            return dependsOn ? [{ name: targetName, dependsOn }] : [];
                        })
                        .toArray(),
                })),
                hasHooks: base.kind === 'base' && base.hasHooks,
            };
        }
    );

    return { project: view.project, stages };
};

/**
 * Wording of the outline `formatExplanation` prints.
 */
export interface FormatExplanationOptions {
    /**
     * What the task runner calls its packages, in `(no upstream projects)`. Default `projects`.
     */
    readonly packages?: string;
}

const formatDependencies = (
    dependencies: readonly DependencyExplanation[],
    packages: string
): string =>
    dependencies
        .map(({ label, upstream }) => {
            if (!upstream) {
                return label;
            }
            const names = upstream.length > 0 ? upstream.join(', ') : `no upstream ${packages}`;
            return `${label} (${names})`;
        })
        .join('; ');

// Lines of a stage line up after its number, e.g. `1. `
const STAGE_INDENT = ' '.repeat('1. '.length);
const HOOK_TARGET_INDENT = `${STAGE_INDENT}  `;

/**
 * Prints an explanation as an indented outline.
 *
 * @param explanation - stages of a package
 * @param [options] - wording
 * @returns human readable outline
 */
export const formatExplanation = (
    { project, stages }: LifecycleExplanation,
    { packages = 'projects' }: FormatExplanationOptions = {}
): string => {
    const lines = [project];

    for (const [index, stage] of stages.entries()) {
        lines.push('', `${index + 1}. ${stage.name}`);
        if (stage.dependsOn.length > 0) {
            lines.push(`${STAGE_INDENT}after: ${formatDependencies(stage.dependsOn, packages)}`);
        }

        for (const hook of stage.hooks) {
            // Targets bound to a stage without hooks are listed under the stage itself
            const indent = stage.hasHooks ? HOOK_TARGET_INDENT : STAGE_INDENT;
            if (stage.hasHooks) {
                lines.push(
                    `${STAGE_INDENT}${hook.name}${hook.targets.length > 0 ? '' : ' (nothing bound)'}`
                );
            }
            for (const target of hook.targets) {
                const after =
                    target.dependsOn.length > 0
                        ? ` (also after: ${formatDependencies(target.dependsOn, packages)})`
                        : '';
                lines.push(`${indent}${target.name}${after}`);
            }
        }
    }

    return lines.join('\n');
};
