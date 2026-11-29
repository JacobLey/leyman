import type { ProjectGraph, TargetConfiguration } from '@nx/devkit';
import type { DependencyExplanation, LifecycleExplanation } from 'lifecycle-planner';
import type { DependsOn } from '#schemas';
import type { LifecyclePlan } from './processor.js';
import { explainLifecycle as explainGenericLifecycle } from 'lifecycle-planner';

export { formatExplanation, type LifecycleExplanation } from 'lifecycle-planner';

// Nx's own config may hold any dependency it accepts, not only those the lifecycle schema allows
type Dependency = DependsOn[number] | NonNullable<TargetConfiguration['dependsOn']>[number];

const normalizeDependency = (
    dependency: Dependency
): { target: string; dependencies?: boolean; projects?: string | string[] } => {
    if (typeof dependency !== 'string') {
        return dependency;
    }
    return dependency.startsWith('^')
        ? { target: dependency.slice(1), dependencies: true }
        : { target: dependency };
};

/**
 * Nx runs a `^` dependency on each upstream project with the target.
 * A project without it is skipped, and its own upstream projects are checked instead.
 *
 * @param graph - project graph
 * @param projectName - project whose upstream projects to resolve
 * @param target - name of the target
 * @returns upstream projects that run the target, in graph order
 */
const resolveUpstream = (graph: ProjectGraph, projectName: string, target: string): string[] => {
    const upstream = new Set<string>();
    const visited = new Set<string>([projectName]);

    const visit = (name: string): void => {
        const dependencies = graph.dependencies[name];
        if (!dependencies) {
            return;
        }
        for (const dependency of dependencies) {
            const node = graph.nodes[dependency.target];
            // External npm nodes and already checked projects
            if (!node || visited.has(dependency.target)) {
                continue;
            }
            visited.add(dependency.target);
            if (node.data.targets && Object.hasOwn(node.data.targets, target)) {
                upstream.add(dependency.target);
            } else {
                visit(dependency.target);
            }
        }
    };
    visit(projectName);

    return [...upstream];
};

const explainDependency = (
    graph: ProjectGraph,
    projectName: string,
    dependency: Dependency
): DependencyExplanation => {
    const { target, dependencies, projects } = normalizeDependency(dependency);
    if (dependencies === true) {
        return {
            label: `^${target}`,
            upstream: resolveUpstream(graph, projectName, target),
        };
    }
    if (projects !== undefined) {
        return {
            label: [projects]
                .flat()
                .map(project => `${project}:${target}`)
                .join(', '),
        };
    }
    return { label: target };
};

/**
 * Describes what runs, and in which order, for the stages of one project.
 *
 * Stage dependencies come from the lifecycle configuration.
 * Bound targets, and their other dependencies, come from the merged project configuration,
 * so they match what Nx runs.
 *
 * @param params - required
 * @param params.plan - lifecycle targets and bindings
 * @param params.graph - project graph, with merged project configurations
 * @param params.project - name of the project to explain
 * @param [params.stage] - only explain this stage, and the stages it runs after
 * @returns stages in run order
 * @throws {Error} when the project or stage does not exist
 */
export const explainLifecycle = ({
    plan,
    graph,
    project,
    stage,
}: {
    plan: LifecyclePlan;
    graph: ProjectGraph;
    project: string;
    stage?: string;
}): LifecycleExplanation => {
    const node = graph.nodes[project];
    if (!node) {
        throw new Error(`Project ${project} not found`);
    }
    const targets = node.data.targets ?? {};

    return explainGenericLifecycle({
        plan,
        stage,
        view: {
            project,
            getLocalTask: dependency => {
                const { target, dependencies, projects } = normalizeDependency(dependency);
                return dependencies !== true && projects === undefined ? target : undefined;
            },
            explainStageDependency: dependency => explainDependency(graph, project, dependency),
            explainBoundTarget: (targetName, { previousHook }) => {
                if (!Object.hasOwn(targets, targetName)) {
                    return null;
                }
                return (targets[targetName]!.dependsOn ?? [])
                    .filter(dependency => {
                        const normalized = normalizeDependency(dependency);
                        return (
                            normalized.target !== previousHook ||
                            normalized.dependencies !== undefined ||
                            normalized.projects !== undefined
                        );
                    })
                    .map(dependency => explainDependency(graph, project, dependency));
            },
        },
    });
};
