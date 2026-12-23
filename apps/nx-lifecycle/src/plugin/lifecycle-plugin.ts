import type {
    CreateDependenciesContext,
    CreateNodes,
    CreateNodesContext,
    CreateNodesResult,
    CreateNodesResultArray,
    ProjectConfiguration,
    TargetConfiguration,
} from '@nx/devkit';
import type { LifecyclePlan, LifecycleTarget } from '#internal/lifecycle/processor.js';
import type { DependsOn } from '#schemas';
import type { LifecyclePluginOptions } from './schema.js';
import Path from 'node:path';
import { createNodesFromFiles, readJsonFile } from '@nx/devkit';
import { deepEqual } from 'fast-equals';
import { NOOP_EXECUTOR, stageOutputs } from '#internal/lifecycle/constants.js';
import { replacedByScriptRemedy } from '#internal/lifecycle/errors.js';
import { planLifecycle } from '#internal/lifecycle/processor.js';
import { findUndefinedDependencies, findUnusedBindings } from '#internal/lifecycle/typos.js';
import { assertProjectJson } from '#schemas';
import { assertLifecyclePluginOptions } from './schema.js';

// Nx's own config may hold any dependency it accepts, not only those the lifecycle schema allows
type Dependency = DependsOn[number] | NonNullable<TargetConfiguration['dependsOn']>[number];

const describeTarget = ({ kind, name, stage }: LifecycleTarget): string => {
    if (kind === 'anchor') {
        return `Start of the ${stage} stage. Waits for the dependencies of the stage`;
    }
    return kind === 'hook' ? `Runs the targets bound to ${name}` : `Runs the ${stage} stage`;
};

/**
 * Nx accepts both `"target"` and `{ "target": "target" }`, and `"^target"` for dependencies.
 *
 * @param dependency - entry of a target's `dependsOn`
 * @returns comparable form of the dependency
 */
const normalizeDependency = (dependency: Dependency): Exclude<Dependency, string> => {
    if (typeof dependency !== 'string') {
        return dependency;
    }
    return dependency.startsWith('^')
        ? { target: dependency.slice(1), dependencies: true }
        : { target: dependency };
};

const hasDependency = (
    dependsOn: TargetConfiguration['dependsOn'],
    expected: Dependency
): boolean => {
    const normalizedExpected = normalizeDependency(expected);
    return (dependsOn ?? []).some(dependency =>
        deepEqual(normalizeDependency(dependency), normalizedExpected)
    );
};

/**
 * Checks the merged configuration of a project still runs bound targets in their stage.
 *
 * @param project - merged project configuration
 * @param plan - lifecycle targets and bindings
 * @returns problems with the wiring of the project, without the project name so they can be grouped
 */
const validateProject = (
    { targets = {} }: ProjectConfiguration,
    { lifecycleTargets, boundTargets }: LifecyclePlan
): string[] => {
    const errors: string[] = [];

    for (const [targetName, lifecycleTarget] of lifecycleTargets) {
        const target = targets[targetName];
        if (target?.executor === 'nx:run-script') {
            errors.push(
                `${targetName} is inferred by nx-lifecycle, but a package.json script has the same name, and Nx runs that instead. ${replacedByScriptRemedy}`
            );
        } else if (
            target &&
            (target.executor !== NOOP_EXECUTOR ||
                lifecycleTarget.dependsOn.some(
                    dependency => !hasDependency(target.dependsOn, dependency)
                ))
        ) {
            errors.push(
                `${targetName} is inferred by nx-lifecycle, but project.json or nx.json targetDefaults override it. Remove it from there`
            );
        }
    }

    for (const [targetName, lifecycleTarget] of boundTargets) {
        const target = targets[targetName];
        if (!target) {
            continue;
        }
        const hook = targets[lifecycleTarget.name];
        if (!hook) {
            errors.push(
                `${targetName} is bound to ${lifecycleTarget.name}, but nx-lifecycle only adds lifecycle targets to projects with a project.json. Add one`
            );
        } else if (!hasDependency(hook.dependsOn, targetName)) {
            errors.push(
                `${targetName} is bound to ${lifecycleTarget.name}, but is not declared in project.json. Declare it there so nx-lifecycle can wire it`
            );
        } else if (!hasDependency(target.dependsOn, lifecycleTarget.previousHook)) {
            errors.push(
                `${targetName} is bound to ${lifecycleTarget.name}, so it must depend on ${lifecycleTarget.previousHook}. A dependsOn in project.json or nx.json targetDefaults replaces the inferred one, so add "${lifecycleTarget.previousHook}" to it`
            );
        }
    }

    return errors;
};

/**
 * Validates plugin options, with errors Nx prints, and plans the lifecycle from them.
 *
 * @param options - plugin options from `nx.json`
 * @returns lifecycle targets and bindings
 * @throws {Error} when options are invalid, or stages and bindings are inconsistent
 */
export const planPluginOptions = (options: LifecyclePluginOptions | undefined): LifecyclePlan => {
    try {
        assertLifecyclePluginOptions(options);
    } catch (err) {
        // Ajv errors, which Nx would not print
        const issues = (err as Error).cause as {
            instancePath: string;
            message: string;
            params: { additionalProperty?: string };
        }[];
        throw new Error(
            [
                'Invalid nx-lifecycle plugin options in nx.json:',
                ...issues.map(({ instancePath, message, params: { additionalProperty } }) => {
                    if (instancePath === '' && additionalProperty === 'warnUnusedBindings') {
                        return '- options/warnUnusedBindings is gone, as a binding no project uses is an error. Remove it, or accept them with "allowUnusedBindings": true';
                    }
                    // Ajv's message leaves out the name of the property
                    const property =
                        additionalProperty === undefined ? '' : `: ${additionalProperty}`;
                    return `- options${instancePath} ${message}${property}`;
                }),
            ].join('\n'),
            { cause: err }
        );
    }
    return planLifecycle(options);
};

const createProjectNode = (
    projectJsonPath: string,
    { lifecycleTargets, boundTargets }: LifecyclePlan,
    context: CreateNodesContext
): CreateNodesResult => {
    const projectJson: unknown = readJsonFile(Path.join(context.workspaceRoot, projectJsonPath));
    assertProjectJson(projectJson);
    const declaredTargets = projectJson.targets ?? {};

    const targets: Record<string, TargetConfiguration> = {};
    const declaredBoundTargets = [...boundTargets].filter(([targetName]) =>
        Object.hasOwn(declaredTargets, targetName)
    );
    for (const [targetName, lifecycleTarget] of lifecycleTargets) {
        targets[targetName] = {
            executor: NOOP_EXECUTOR,
            // See `stageOutputs`
            outputs: [...stageOutputs],
            dependsOn: [
                // The schema validates `params`, but types it as a plain string
                ...(lifecycleTarget.dependsOn as NonNullable<TargetConfiguration['dependsOn']>),
                ...declaredBoundTargets
                    .filter(([, { name }]) => name === targetName)
                    .map(([boundTarget]) => boundTarget),
            ],
            metadata: {
                description: describeTarget(lifecycleTarget),
            },
        };
    }

    for (const [targetName, lifecycleTarget] of declaredBoundTargets) {
        targets[targetName] = {
            dependsOn: [lifecycleTarget.previousHook],
        };
    }

    return {
        projects: {
            [Path.dirname(projectJsonPath)]: { targets },
        },
    };
};

/**
 * Adds the anchor, hook and stage targets to every project with a `project.json`,
 * and wires the bound targets declared there.
 *
 * This infers lifecycle targets, instead of writing them to `nx.json` and `project.json`.
 *
 * @param projectJsonPaths - every `project.json` in the workspace, relative to its root
 * @param options - plugin options from `nx.json`
 * @param context - workspace root and configuration
 * @returns inferred targets of each project
 */
const createLifecycleNodes = async (
    projectJsonPaths: readonly string[],
    options: LifecyclePluginOptions | undefined,
    context: CreateNodesContext
): Promise<CreateNodesResultArray> => {
    const lifecyclePlan = planPluginOptions(options);

    return createNodesFromFiles(
        projectJsonPath => createProjectNode(projectJsonPath, lifecyclePlan, context),
        projectJsonPaths,
        options,
        context
    );
};

// eslint-disable-next-line unicorn/no-non-function-verb-prefix -- Nx loads plugins by this export name
export const createNodes: CreateNodes<LifecyclePluginOptions> = [
    '**/project.json',
    createLifecycleNodes,
];

/**
 * Nx applies `nx.json` `targetDefaults` and `project.json` on top of inferred targets,
 * replacing `dependsOn` rather than merging it.
 * This runs on the merged configuration, and fails if a bound target lost its wiring,
 * a stage depends on a target that doesn't exist, or no project has a bound target.
 *
 * @param options - plugin options from `nx.json`
 * @param context - merged project configurations
 * @returns no extra dependencies
 * @throws {Error} when options are invalid, a bound target lost its wiring, or a stage or binding names a target
 *   no project has
 */
export const createDependencies = (
    options: LifecyclePluginOptions | undefined,
    context: CreateDependenciesContext
): [] => {
    const lifecyclePlan = planPluginOptions(options);

    // The same problem in many projects usually comes from nx.json targetDefaults, so report it once
    const errors = new Map<string, string[]>();
    const definedTargets = new Set<string>();

    for (const [projectName, project] of Object.entries(context.projects)) {
        for (const error of validateProject(project, lifecyclePlan)) {
            const projectNames = errors.get(error) ?? [];
            projectNames.push(projectName);
            errors.set(error, projectNames);
        }
        if (project.targets) {
            for (const targetName of Object.keys(project.targets)) {
                definedTargets.add(targetName);
            }
        }
    }

    const problems = [
        ...[
            ...findUndefinedDependencies(lifecyclePlan, definedTargets),
            ...(options?.allowUnusedBindings === true
                ? []
                : findUnusedBindings(lifecyclePlan, definedTargets)),
        ].map(error => `- ${error}`),
        ...errors
            .entries()
            .map(([error, projectNames]) => `- ${error}\n  Projects: ${projectNames.join(', ')}`),
    ];
    if (problems.length > 0) {
        throw new Error(
            ['nx-lifecycle targets are not wired as configured:', ...problems].join('\n')
        );
    }

    return [];
};
