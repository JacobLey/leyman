/**
 * The stage to depend on instead of its anchor or a hook, written the same way, e.g. `^build` for `^build:_`.
 *
 * @param params - required
 * @param params.label - the dependency as written
 * @param params.taskName - name of the anchor or hook in it
 * @param params.stage - its stage
 * @returns dependency on the stage
 */
export const suggestStage = ({
    label,
    taskName,
    stage,
}: {
    readonly label: string;
    readonly taskName: string;
    readonly stage: string;
}): string => {
    // The task name ends the dependency in each format (`^task`, `pkg#task`), so replace the last one
    const index = label.lastIndexOf(taskName);
    return index === -1
        ? stage
        : `${label.slice(0, index)}${stage}${label.slice(index + taskName.length)}`;
};
