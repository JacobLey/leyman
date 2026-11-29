export const NOOP_EXECUTOR = 'nx:noop';

/**
 * Outputs of the anchor, hook and stage targets: none. Without `outputs`, Nx gives a target named `build` or `prepare`
 * `{projectRoot}/dist` and similar, so a bound target hashing its dependencies' outputs
 * (`dependentTasksOutputFiles`) would hash its own project's previous build through the stage it runs after, and a
 * change rebuilt twice. See
 * https://github.com/nrwl/nx/blob/24.1.0/packages/nx/src/tasks-runner/utils.ts (`getOutputsForTargetAndConfiguration`).
 */
export const stageOutputs: readonly string[] = [];
