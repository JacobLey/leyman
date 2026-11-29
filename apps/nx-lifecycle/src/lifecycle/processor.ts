import type {
    DependencyFormat,
    LifecyclePlan as GenericLifecyclePlan,
    LifecycleTarget as GenericLifecycleTarget,
} from 'lifecycle-planner';
import type { AllTargets, DependsOn, NxJson, ProjectJson } from '#schemas';
import type { NormalizedOptions } from './normalizer.js';
import {
    planLifecycle as planGenericLifecycle,
    rewriteDependsOn,
    validateStaleDependencies,
} from 'lifecycle-planner';
import { isEmpty } from '#schemas';
import { NOOP_EXECUTOR, stageOutputs } from './constants.js';

export type ProcessorOptions = Pick<NormalizedOptions, 'bindings' | 'stages'>;

type Dependency = DependsOn[number];
export type LifecycleTarget = GenericLifecycleTarget<Dependency>;
export type LifecyclePlan = GenericLifecyclePlan<Dependency>;

const getLabel = (dependency: Dependency): string =>
    typeof dependency === 'string' ? dependency : dependency.target;

/**
 * Nx writes a dependency as `"target"` or `{ "target": "target" }`,
 * with a leading `^` for the target of the projects a project depends on.
 */
export const nxDependencyFormat: DependencyFormat<Dependency> = {
    getLabel,
    getTaskName: dependency => getLabel(dependency).replace(/^\^/v, ''),
};

/**
 * Calculates the lifecycle targets, and the hook each bound target runs in.
 * Shared by the executor, which writes the result to files, and the plugin, which infers it.
 *
 * @param options - stages and bindings
 * @returns lifecycle targets and bound targets
 * @throws {Error} if stages or bindings are inconsistent
 */
export const planLifecycle = (options: ProcessorOptions): LifecyclePlan =>
    planGenericLifecycle(options, nxDependencyFormat);

/**
 * Targets an earlier configuration wrote to `nx.json` that this one no longer generates.
 *
 * @param params - required
 * @param params.lifecycleTargets - targets this configuration generates
 * @param params.nxJson - current `nx.json`
 * @returns names of the stale targets
 */
const calculateStaleTargets = ({
    lifecycleTargets,
    nxJson,
}: {
    lifecycleTargets: LifecyclePlan['lifecycleTargets'];
    nxJson: NxJson;
}): Set<string> => {
    const staleTargets = new Set<string>();

    if (!nxJson.targetDefaults) {
        return staleTargets;
    }

    for (const [targetName, target] of Object.entries(nxJson.targetDefaults)) {
        if (!lifecycleTargets.has(targetName) && '__lifecycle' in (target.configurations ?? {})) {
            staleTargets.add(targetName);
        }
    }

    return staleTargets;
};

const processNxJson = ({
    nxJson,
    plan,
    staleTargets,
}: {
    nxJson: NxJson;
    plan: LifecyclePlan;
    staleTargets: ReadonlySet<string>;
}): NxJson => {
    const { lifecycleTargets, boundTargets } = plan;
    const originalTargets = nxJson.targetDefaults ?? {};
    const targetDefaults = { ...originalTargets };
    const lifecycles: AllTargets = {};
    for (const [targetName, target] of lifecycleTargets) {
        lifecycles[targetName] = {
            executor: NOOP_EXECUTOR,
            // See `stageOutputs`
            outputs: [...stageOutputs],
            dependsOn: [
                ...target.dependsOn,
                ...boundTargets
                    .entries()
                    .filter(([, { name }]) => name === targetName)
                    .map(([boundTarget]) => boundTarget),
            ],
            configurations: {
                __lifecycle: {},
            },
        };
    }

    for (const [targetName, originalTarget] of Object.entries(targetDefaults)) {
        if (staleTargets.has(targetName) || lifecycleTargets.has(targetName)) {
            if ('__lifecycle' in (originalTarget.configurations ?? {})) {
                // eslint-disable-next-line @typescript-eslint/no-dynamic-delete -- Targets are JSON, written back to the file, so not a `Map`
                delete targetDefaults[targetName];
            } else {
                throw new Error(`Overlap in lifecycle hook and target: ${targetName}`);
            }
        } else {
            targetDefaults[targetName] = {
                ...originalTarget,
                dependsOn: rewriteDependsOn(
                    {
                        plan,
                        staleTargets,
                        target: targetName,
                        dependsOn: originalTarget.dependsOn ?? [],
                    },
                    nxDependencyFormat
                ),
            };
        }
    }

    // A bound target without target defaults still needs to run in its hook
    for (const [targetName, lifecycleTarget] of boundTargets) {
        targetDefaults[targetName] ??= { dependsOn: [lifecycleTarget.previousHook] };
    }

    Object.assign(targetDefaults, lifecycles);

    for (const [targetName, target] of Object.entries(targetDefaults)) {
        if (target.dependsOn!.length > 0) {
            continue;
        }

        const originalTarget = originalTargets[targetName] ?? {};
        if (!originalTarget.dependsOn) {
            delete target.dependsOn;
        }
    }

    return {
        ...nxJson,
        targetDefaults,
    };
};

const processProjectJson = ({
    projectJson,
    plan,
    staleTargets,
}: {
    projectJson: ProjectJson;
    plan: LifecyclePlan;
    staleTargets: ReadonlySet<string>;
}): ProjectJson => {
    const { lifecycleTargets } = plan;
    const originalTargets = projectJson.targets ?? {};
    const targets = { ...originalTargets };
    const lifecycles: AllTargets = {};
    for (const targetName of lifecycleTargets.keys()) {
        lifecycles[targetName] = {};
    }

    for (const [targetName, target] of Object.entries(targets)) {
        if (staleTargets.has(targetName) || lifecycleTargets.has(targetName)) {
            // Lifecycle targets are never written with an executor, so one with an executor is the project's own target
            if ('executor' in target || 'command' in target) {
                throw new Error(`Overlap in lifecycle hook and project.json target: ${targetName}`);
            }
            // eslint-disable-next-line @typescript-eslint/no-dynamic-delete -- Targets are JSON, written back to the file, so not a `Map`
            delete targets[targetName];
        } else if (target.dependsOn) {
            targets[targetName] = {
                ...target,
                dependsOn: rewriteDependsOn(
                    { plan, staleTargets, target: targetName, dependsOn: target.dependsOn },
                    nxDependencyFormat
                ),
            };
        }
    }

    const processedTargets = {
        ...targets,
        ...lifecycles,
    };

    if (!('targets' in projectJson) && isEmpty(processedTargets)) {
        return projectJson;
    }

    return {
        ...projectJson,
        targets: processedTargets,
    };
};

export const processNxAndProjectJsons = ({
    nxJson,
    projectJsons,
    options,
}: {
    nxJson: NxJson;
    projectJsons: ProjectJson[];
    options: ProcessorOptions;
}): {
    processedNxJson: NxJson;
    processedProjectJsons: ProjectJson[];
} => {
    const plan = planLifecycle(options);
    const staleTargets = calculateStaleTargets({
        lifecycleTargets: plan.lifecycleTargets,
        nxJson,
    });
    validateStaleDependencies(
        {
            staleTargets,
            stages: options.stages,
            configFile: 'nx.json',
        },
        nxDependencyFormat
    );

    const processedNxJson = processNxJson({ nxJson, plan, staleTargets });

    const processedProjectJsons = projectJsons.map(projectJson =>
        processProjectJson({ projectJson, plan, staleTargets })
    );

    const response: ReturnType<typeof processNxAndProjectJsons> = {
        processedNxJson,
        processedProjectJsons,
    };

    if (!('targetDefaults' in nxJson) && isEmpty(processedNxJson.targetDefaults)) {
        delete response.processedNxJson.targetDefaults;
    }

    return response;
};
