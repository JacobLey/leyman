export type { CodeImplementation, CodeImplementations, RuleKind } from '#internal/lib/analyze.js';
export {
    type AfterInput,
    buildPolicy,
    type CheckRules,
    type CheckSchema,
    type Cond,
    defineSchema,
    type FactTypeInput,
    type FactValueOf,
    type GroupInput,
    type Kit,
    type Op,
    type PolicyTypes,
    type RelationalType,
    type ResourceInput,
    type ResourceRules,
    type RowFactInput,
    type RowOf,
    type Rule,
    type RuleSetInput,
    type RulesInput,
    type SchemaInput,
    type TypesOf,
    type TypesOfPolicy,
    type ValueOf,
    type WritesInput,
} from '#internal/lib/builder.js';
export type {
    PolicyDescription,
    RuleDescription,
    ScopeDescription,
    TierDescription,
} from '#internal/lib/describe.js';
export type {
    CodeDocument,
    Condition,
    FactRelation,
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
    LamassuApplyError,
    LamassuCodeRuleError,
    LamassuDeniedError,
    LamassuError,
    LamassuLoaderError,
    LamassuPolicyError,
    LamassuRowError,
    LamassuUsageError,
} from '#internal/lib/errors.js';
export type { LoaderContext } from '#internal/lib/gate.js';
export type {
    CandidateAnswer,
    CandidateRequest,
    CursorMode,
    CursorSeal,
} from '#internal/lib/paging.js';
export {
    type CandidateFetcher,
    closeScope,
    type CursorOf,
    createGate,
    definePolicy,
    describePolicy,
    type Gate,
    type GateOptions,
    type KeyOf,
    type Fetching,
    type FromKeysMode,
    type Policy,
    type ResourceLoader,
    type RowFactLoader,
    type Sources,
    type UntypedPolicy,
    type Viewed,
    type ViewerFactLoader,
    type Views,
    type WriteManyMode,
    type WriteManyRequest,
    type WriteRequest,
    type WriteViews,
} from '#internal/lib/policy.js';
export type { AuditEntry, Principal } from '#internal/lib/principal.js';
export type {
    Scope,
    ScopeComparison,
    ScopeFilter,
    ScopeTerm,
    ScopeTest,
    Widened,
    WidenReason,
} from '#internal/lib/scope.js';
export { SPEC_VERSION } from '#internal/lib/spec-version.js';
export { type Unchecked, unchecked, type UncheckedOf } from '#internal/lib/unchecked.js';
export type { DecidedBy, Key, RuleOutcome, Verdict } from '#internal/lib/verdict.js';
export type {
    Applied,
    Applier,
    ApplierInput,
    Approval,
    Authorized,
    AuthorizedMany,
    Invalid,
    WriteVerdict,
} from '#internal/lib/write.js';
