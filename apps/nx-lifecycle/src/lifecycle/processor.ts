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
    validateDroppedDependencies,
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
 * Targets this or an earlier configuration wrote to `nx.json`.
 *
 * @param nxJson - current `nx.json`
 * @returns names of the targets
 */
const findWrittenTargets = ({ targetDefaults = {} }: NxJson): Set<string> =>
    new Set(
        Object.entries(targetDefaults)
            .filter(([, { configurations = {} }]) => '__lifecycle' in configurations)
            .map(([targetName]) => targetName)
    );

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

/**
 * A `project.json`, with the name Nx has for the project, which the file may leave out.
 */
export interface NamedProjectJson {
    readonly name: string;
    readonly projectJson: ProjectJson;
}

const processProjectJson = ({
    name,
    projectJson,
    plan,
    staleTargets,
    writtenTargets,
}: NamedProjectJson & {
    plan: LifecyclePlan;
    staleTargets: ReadonlySet<string>;
    writtenTargets: ReadonlySet<string>;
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
            // Lifecycle targets are never written with an executor, so one with an executor is the project's own target.
            // So is one with anything in it, before the lifecycle is first written to nx.json
            if (
                'executor' in target ||
                'command' in target ||
                (!writtenTargets.has(targetName) && !isEmpty(target))
            ) {
                throw new Error(
                    `Overlap in lifecycle hook and project.json target: ${targetName} of ${name}. Writing the lifecycle would replace it, so rename the target and bind it to a hook, or remove it`
                );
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
    projectJsons: readonly NamedProjectJson[];
    options: ProcessorOptions;
}): {
    processedNxJson: NxJson;
    processedProjectJsons: ProjectJson[];
} => {
    const plan = planLifecycle(options);
    const writtenTargets = findWrittenTargets(nxJson);
    // Those this configuration no longer generates
    const staleTargets = writtenTargets.difference(plan.lifecycleTargets);
    validateStaleDependencies(
        {
            staleTargets,
            stages: options.stages,
            configFile: 'nx.json',
        },
        nxDependencyFormat
    );

    const { targetDefaults = {} } = nxJson;
    validateDroppedDependencies(
        {
            plan,
            staleTargets,
            generated: Object.fromEntries(
                writtenTargets
                    .values()
                    .map(name => [name, targetDefaults[name]!.dependsOn ?? []] as const)
            ),
            targets: [
                { of: 'nx.json targetDefaults', targets: targetDefaults },
                ...projectJsons.map(({ name, projectJson: { targets = {} } }) => ({
                    targets,
                    of: name,
                })),
            ].flatMap(({ of, targets }) =>
                Object.entries(targets).map(([name, { dependsOn = [] }]) => ({
                    name,
                    dependsOn,
                    label: `Target ${name} of ${of}`,
                }))
            ),
        },
        nxDependencyFormat
    );

    const processedNxJson = processNxJson({ nxJson, plan, staleTargets });

    const processedProjectJsons = projectJsons.map(project =>
        processProjectJson({ ...project, plan, staleTargets, writtenTargets })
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
