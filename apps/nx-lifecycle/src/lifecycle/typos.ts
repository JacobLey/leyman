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
 * Dependencies of stages on a name that is neither a stage nor a target of any project. Nx runs nothing for one, without
 * an error, so a stage with a typo would only run too early.
 *
 * @param plan - lifecycle targets
 * @param targetNames - every target of every project
 * @returns errors, one for each dependency
 */
export const findUndefinedDependencies = (
    { lifecycleTargets }: LifecyclePlan,
    targetNames: ReadonlySet<string>
): string[] => {
    const isDefined = (targetName: string): boolean =>
        targetNames.has(targetName) || lifecycleTargets.has(targetName);

    return lifecycleTargets
        .values()
        .filter(({ kind }) => kind === 'anchor')
        .flatMap(({ stage, dependsOn }) =>
            dependsOn
                .filter(
                    dependency => !doesExist(nxDependencyFormat.getTaskName(dependency), isDefined)
                )
                .map(
                    dependency =>
                        `Stage ${stage} depends on ${nxDependencyFormat.getLabel(dependency)}, which is not a stage, or a target of any project, so Nx would run nothing for it. Correct the name, or remove it from the dependsOn of the stage`
                )
        )
        .toArray();
};

/**
 * Bound targets that no project has, which is usually a typo. Nx runs nothing for one, without an error.
 *
 * @param plan - which targets are bound
 * @param targetNames - every target of every project
 * @returns errors, one for each target
 */
export const findUnusedBindings = (
    { boundTargets }: LifecyclePlan,
    targetNames: ReadonlySet<string>
): string[] =>
    boundTargets
        .keys()
        .filter(targetName => !targetNames.has(targetName))
        .map(
            targetName =>
                `Bound target ${targetName} is not defined in any project, so the binding does nothing. Correct or remove it, or set allowUnusedBindings if projects add the target later`
        )
        .toArray();
