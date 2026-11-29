export {
    getInternalTargets,
    rewriteDependsOn,
    validateStaleDependencies,
} from './lib/dependencies.js';
export { planLifecycle } from './lib/plan.js';
export { bindingsSchema, hooksSchema, makeStagesSchema, type StagesSchema } from './lib/schema.js';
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
