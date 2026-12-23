export {
    getInternalTargets,
    rewriteDependsOn,
    validateDroppedDependencies,
    validateStaleDependencies,
} from './lib/dependencies.js';
export {
    type BoundTargetExplanation,
    type DependencyExplanation,
    explainLifecycle,
    type FormatExplanationOptions,
    formatExplanation,
    getStageNames,
    type HookExplanation,
    type LifecycleExplanation,
    type LifecycleView,
    type StageExplanation,
} from './lib/explain.js';
export { planLifecycle } from './lib/plan.js';
export { bindingsSchema, makeStagesSchema, type StagesSchema } from './lib/schema.js';
export type {
    AnchorTarget,
    BoundLifecycleTarget,
    DependencyFormat,
    HookTarget,
    LifecycleConfig,
    LifecyclePlan,
    LifecycleStage,
    LifecycleTarget,
    StageTarget,
} from './lib/types.js';
