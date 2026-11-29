/**
 * A stage, such as `build` or `test`, as configured.
 *
 * @template Dependency - entry of the task runner's `dependsOn`
 */
export interface LifecycleStage<Dependency> {
    /**
     * Tasks the stage runs after, in the task runner's own format, e.g. `^build` to run after `build`
     * of every package the package depends on.
     */
    readonly dependsOn?: readonly Dependency[] | undefined;
    /**
     * Steps of the stage in the order they run. Each becomes the `stage:hook` target.
     */
    readonly hooks?: readonly string[] | undefined;
}

/**
 * Stages and the targets bound to their hooks.
 *
 * @template Dependency - entry of the task runner's `dependsOn`
 */
export interface LifecycleConfig<Dependency> {
    /**
     * Stages by name.
     */
    readonly stages: Readonly<Record<string, LifecycleStage<Dependency>>>;
    /**
     * Target names mapped to the hook they run in, in `stage:hook` format,
     * or the stage itself for a stage without hooks.
     */
    readonly bindings: Readonly<Record<string, string>>;
}

/**
 * How the planner reads a task runner's dependencies.
 *
 * @template Dependency - entry of the task runner's `dependsOn`
 */
export interface DependencyFormat<Dependency> {
    /**
     * Name of the target a dependency refers to, without what says which packages run it,
     * e.g. `build` for `^build` or `web#build`.
     */
    readonly getTaskName: (dependency: Dependency) => string;
    /**
     * The dependency as written, for error messages, e.g. `^build` or `web#build`.
     * It contains the task name, which an error replaces to suggest a fix.
     */
    readonly getLabel: (dependency: Dependency) => string;
}

interface BaseLifecycleTarget {
    /**
     * Name of the target, e.g. `build:_`, `build:compile` or `build`.
     */
    readonly name: string;
    /**
     * Stage the target belongs to.
     */
    readonly stage: string;
}

/**
 * The `stage:_` target that starts a stage, after the dependencies of the stage.
 *
 * @template Dependency - entry of the task runner's `dependsOn`
 */
export interface AnchorTarget<Dependency> extends BaseLifecycleTarget {
    readonly kind: 'anchor';
    /**
     * Dependencies of the stage, as configured.
     */
    readonly dependsOn: readonly Dependency[];
}

/**
 * The `stage:hook` target that runs the targets bound to the hook, after the hook before it.
 */
export interface HookTarget extends BaseLifecycleTarget {
    readonly kind: 'hook';
    /**
     * The hook before it, or the anchor for the first hook.
     */
    readonly dependsOn: readonly [string];
    /**
     * The hook before it, or the anchor for the first hook, which bound targets depend on.
     */
    readonly previousHook: string;
}

/**
 * The `stage` target, which ends the stage after its last hook.
 * A stage without hooks runs its bound targets itself.
 */
export interface StageTarget extends BaseLifecycleTarget {
    readonly kind: 'base';
    /**
     * The last hook, or the anchor for a stage without hooks.
     */
    readonly dependsOn: readonly [string];
    /**
     * The last hook, or the anchor for a stage without hooks, which bound targets depend on.
     */
    readonly previousHook: string;
    /**
     * Whether the stage has hooks, so targets are bound to them rather than to the stage.
     */
    readonly hasHooks: boolean;
}

/**
 * A target the planner generates.
 *
 * @template Dependency - entry of the task runner's `dependsOn`
 */
export type LifecycleTarget<Dependency> = AnchorTarget<Dependency> | HookTarget | StageTarget;

/**
 * A target that bound targets can run in.
 */
export type BoundLifecycleTarget = HookTarget | StageTarget;

/**
 * Every target a lifecycle generates, and where each bound target runs.
 *
 * @template Dependency - entry of the task runner's `dependsOn`
 */
export interface LifecyclePlan<Dependency> {
    /**
     * Every anchor, hook and stage target by name, in the order the stages and hooks are configured.
     */
    readonly lifecycleTargets: ReadonlyMap<string, LifecycleTarget<Dependency>>;
    /**
     * Bound target names mapped to the lifecycle target they run in.
     */
    readonly boundTargets: ReadonlyMap<string, BoundLifecycleTarget>;
}
