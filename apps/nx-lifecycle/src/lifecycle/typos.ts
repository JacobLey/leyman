import type { LifecyclePlan } from './processor.js';
import { nxDependencyFormat } from './processor.js';

/**
 * Nx also reads a dependency as a pattern (`build-*`), which may match nothing yet.
 */
const patternCharacters = /[!\(*?\[\{]/v;

/**
 * Whether a dependency names a target some project has.
 *
 * @param taskName - dependency without its leading `^`
 * @param isDefined - whether a target exists in any project
 * @returns false if Nx would find nothing to run
 */
const doesExist = (taskName: string, isDefined: (targetName: string) => boolean): boolean => {
    if (isDefined(taskName) || patternCharacters.test(taskName)) {
        return true;
    }
    // `project:target`, where either may have colons of its own
    const segments = taskName.split(':');
    return segments.some((_, i) => i > 0 && isDefined(segments.slice(i).join(':')));
};

/**
 * Warnings for names in the lifecycle that no project has a target for. Nx runs nothing for them, without an error, so
 * a typo would only show as a stage that runs too early or without a task.
 *
 * @param plan - lifecycle targets and bindings
 * @param targetNames - every target of every project
 * @param options - which to report
 * @param options.bindings - report bound targets, and not only the dependencies of stages
 * @returns warnings, one for each name
 */
export const findUndefinedTargets = (
    { boundTargets, lifecycleTargets }: LifecyclePlan,
    targetNames: ReadonlySet<string>,
    { bindings }: { readonly bindings: boolean }
): string[] => {
    const isDefined = (targetName: string): boolean =>
        targetNames.has(targetName) || lifecycleTargets.has(targetName);

    const unbound = bindings
        ? boundTargets
              .keys()
              .filter(targetName => !targetNames.has(targetName))
              .map(
                  targetName =>
                      `Bound target ${targetName} is not defined in any project. Is it a typo?`
              )
        : [];
    const unmet = lifecycleTargets
        .values()
        .filter(({ kind }) => kind === 'anchor')
        .flatMap(({ stage, dependsOn }) =>
            dependsOn
                .filter(
                    dependency => !doesExist(nxDependencyFormat.getTaskName(dependency), isDefined)
                )
                .map(
                    dependency =>
                        `Stage ${stage} depends on ${nxDependencyFormat.getLabel(dependency)}, which is not a stage, or a target of any project. Is it a typo?`
                )
        );
    return [...unbound, ...unmet];
};
