export type { CodeImplementation, CodeImplementations, RuleKind } from '#internal/lib/analyze.js';
export {
    BuiltPolicy,
    buildPolicy,
    type CheckSchema,
    type Cond,
    defineSchema,
    type FactTypeInput,
    type FactValueOf,
    type Kit,
    type Op,
    type PolicyTypes,
    type ResourceInput,
    type ResourceRules,
    type RowFactInput,
    type RowOf,
    type Rule,
    type RulesInput,
    type SchemaInput,
    type TypesOf,
    type TypesOfPolicy,
    type ValueOf,
} from '#internal/lib/builder.js';
export type {
    PolicyDescription,
    RuleDescription,
    TierDescription,
} from '#internal/lib/describe.js';
export type {
    CodeDocument,
    Condition,
    FactType,
    Operand,
    PolicyDocument,
    RecordType,
    ResourceDocument,
    RowFactDocument,
    RuleDocument,
    ValueTypeName,
    ViewDocument,
    ViewerFactDocument,
} from '#internal/lib/document.js';
export {
    LamassuCodeRuleError,
    LamassuDeniedError,
    LamassuError,
    LamassuLoaderError,
    LamassuPolicyError,
    LamassuRowError,
    LamassuUsageError,
} from '#internal/lib/errors.js';
export type { LoaderContext } from '#internal/lib/gate.js';
export type { LoadLogEntry, MemoryWorld } from '#internal/lib/memory.js';
export {
    createGate,
    definePolicy,
    describePolicy,
    type Gate,
    type GateOptions,
    type KeyOf,
    memorySources,
    Policy,
    type Sources,
    type UntypedPolicy,
    type Viewed,
    type Views,
} from '#internal/lib/policy.js';
export type { AuditEntry, Principal } from '#internal/lib/principal.js';
export { SPEC_VERSION } from '#internal/lib/spec-version.js';
export type { DecidedBy, Key, RuleOutcome, Verdict } from '#internal/lib/verdict.js';
