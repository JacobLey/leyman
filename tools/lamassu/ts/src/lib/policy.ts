import type { CodeImplementations, CompiledPolicy } from '#internal/lib/analyze.js';
import type { PolicyTypes } from '#internal/lib/builder.js';
import type { PolicyDescription } from '#internal/lib/describe.js';
import type { PolicyDocument } from '#internal/lib/document.js';
import type { LoaderContext, RuntimeGate } from '#internal/lib/gate.js';
import type { LoadLogEntry, MemoryWorld } from '#internal/lib/memory.js';
import type { AuditEntry, Principal } from '#internal/lib/principal.js';
import type { Scope } from '#internal/lib/scope.js';
import type { Verdict } from '#internal/lib/verdict.js';
import { analyze } from '#internal/lib/analyze.js';
import { describeCompiled } from '#internal/lib/describe.js';
import { checkShape } from '#internal/lib/document.js';
import { LamassuUsageError } from '#internal/lib/errors.js';
import { createRuntimeGate } from '#internal/lib/gate.js';
import { createMemorySources } from '#internal/lib/memory.js';

declare const phantom: unique symbol;

/**
 * A policy checked and compiled, ready to create gates from: made only by `buildPolicy` and `definePolicy`. Typed by `T`
 * when built with `buildPolicy`; an imported document is typed loosely, and checked at run time alike.
 *
 * @template T - the policy's types: subject, facts, and per resource its row, key, facts and views
 */
export interface Policy<T extends PolicyTypes = UntypedPolicy> {
    readonly [phantom]?: T;
    /**
     * The policy document: plain data, the same an exported spec file holds, deeply frozen.
     */
    readonly document: PolicyDocument;
}

// Each policy's compiled form, kept out of the public surface. A brand check too: an object that only looks like a
// policy has none
const compiledPolicies = new WeakMap<Policy<PolicyTypes>, CompiledPolicy>();

const compiledOf = (policy: unknown): CompiledPolicy => {
    const compiled =
        typeof policy === 'object' && policy !== null
            ? compiledPolicies.get(policy as Policy<PolicyTypes>)
            : undefined;
    if (compiled === undefined) {
        throw new LamassuUsageError('Expected a policy from buildPolicy or definePolicy');
    }
    return compiled;
};

const deepFreeze = <V>(value: V): V => {
    if (typeof value === 'object' && value !== null) {
        for (const nested of Object.values(value)) {
            deepFreeze(nested);
        }
        Object.freeze(value);
    }
    return value;
};

/**
 * Checks and compiles a policy document: its shape, then its meaning. The policy holds a frozen copy, so changing the
 * document afterwards changes nothing.
 *
 * @template T - the policy's types
 * @param document - plain data, from a file or the builder
 * @param code - code rule implementations, by resource then name
 * @returns the policy, holding the copy and its compiled form
 * @throws {Error} a `LamassuPolicyError` when it isn't a valid policy
 */
export const compilePolicy = <T extends PolicyTypes>(
    document: unknown,
    code: CodeImplementations
): Policy<T> => {
    const copy = deepFreeze(structuredClone(checkShape(document)));
    const policy: Policy<T> = Object.freeze({ document: copy });
    compiledPolicies.set(policy, analyze(copy, code));
    return policy;
};

/**
 * The types of a policy imported as a document: any resource, view, fact or column, each optional.
 */
export interface UntypedPolicy extends PolicyTypes {
    readonly subject: number | string;
    readonly viewerFacts: Readonly<Record<string, unknown>>;
    readonly requiredViewerFacts: never;
    readonly resources: Readonly<
        Record<
            string,
            {
                readonly row: Readonly<Record<string, unknown>>;
                readonly key: string;
                readonly facts: Readonly<
                    Record<string, { readonly key: string; readonly value: unknown }>
                >;
                readonly views: Readonly<Record<string, string>>;
                readonly requiredFacts: never;
                readonly requiredLoaders: never;
            }
        >
    >;
}

/**
 * Checks and compiles a policy document read from a file (SPEC.md, "Checking a policy"): its shape, then its meaning.
 * `buildPolicy` returns a policy already; this is for documents written or exported elsewhere.
 *
 * @param policy - a policy document (parsed JSON or YAML)
 * @param options - the implementations of its code rules
 * @param options.code - code rule implementations, by resource then name
 * @returns the policy, typed loosely
 * @throws {Error} a `LamassuPolicyError` when it isn't a valid policy
 */
export const definePolicy = (
    policy: unknown,
    options: { readonly code?: CodeImplementations } = {}
): Policy => compilePolicy(policy, options.code ?? {});

/**
 * Describes what the analyzer derived from a policy: tiers, each rule's tier and copy-safety, required sources, and
 * delegations.
 *
 * @param policy - from `definePolicy`
 * @returns plain data, the same in every implementation
 */
export const describePolicy = (policy: Policy<PolicyTypes>): PolicyDescription =>
    describeCompiled(compiledOf(policy));

type Resources<T extends PolicyTypes> = T['resources'];
type ResourceName<T extends PolicyTypes> = string & keyof Resources<T>;
type ViewName<T extends PolicyTypes, R extends ResourceName<T>> = string &
    keyof Resources<T>[R]['views'];
type RowOf<T extends PolicyTypes, R extends ResourceName<T>> = Resources<T>[R]['row'];

/**
 * A row's key, by its resource's key columns.
 *
 * @template T - the policy's types
 * @template R - the name of a resource in the policy
 */
export type KeyOf<T extends PolicyTypes, R extends ResourceName<T>> = Pick<
    RowOf<T, R>,
    Resources<T>[R]['key']
>;

type ViewIdOf<T extends PolicyTypes> = {
    [R in ResourceName<T>]: `${R}.${ViewName<T, R>}`;
}[ResourceName<T>];

/**
 * A row as a gate returns it: the key and the columns of every required view, and each optional view as granted (with
 * its columns) or not.
 *
 * @template T - the policy's types
 * @template R - the name of the resource
 * @template Req - the required views
 * @template Opt - the optional views
 */
export type Viewed<
    T extends PolicyTypes,
    R extends ResourceName<T>,
    Req extends ViewName<T, R>,
    Opt extends ViewName<T, R>,
> = Pick<RowOf<T, R>, Resources<T>[R]['key'] | Resources<T>[R]['views'][Req]> & {
    readonly views: {
        readonly [O in Opt]:
            | { readonly granted: false }
            | {
                  readonly granted: true;
                  readonly value: Pick<
                      RowOf<T, R>,
                      Resources<T>[R]['key'] | Resources<T>[R]['views'][O]
                  >;
              };
    };
};

type Loader<Value> = (context: LoaderContext) => Promise<Value> | Value;
type BatchLoader<K, Value> = (
    keys: readonly K[],
    context: LoaderContext
) => Promise<readonly Value[]> | readonly Value[];

type RowFactLoaders<T extends PolicyTypes, R extends ResourceName<T>> = {
    readonly [N in Exclude<
        keyof Resources<T>[R]['facts'],
        Resources<T>[R]['requiredFacts']
    >]?: BatchLoader<
        Pick<RowOf<T, R>, Resources<T>[R]['facts'][N]['key']>,
        Resources<T>[R]['facts'][N]['value']
    >;
} & {
    readonly [N in Resources<T>[R]['requiredFacts'] & keyof Resources<T>[R]['facts']]: BatchLoader<
        Pick<RowOf<T, R>, Resources<T>[R]['facts'][N]['key']>,
        Resources<T>[R]['facts'][N]['value']
    >;
};

type ResourceSources<T extends PolicyTypes, R extends ResourceName<T>> = ([
    Resources<T>[R]['requiredFacts'],
] extends [never]
    ? { readonly facts?: RowFactLoaders<T, R> }
    : { readonly facts: RowFactLoaders<T, R> }) &
    ([Resources<T>[R]['requiredLoaders']] extends [never]
        ? { readonly load?: BatchLoader<KeyOf<T, R>, RowOf<T, R> | null> }
        : { readonly load: BatchLoader<KeyOf<T, R>, RowOf<T, R> | null> });

type NeedsSources<T extends PolicyTypes, R extends ResourceName<T>> = [
    Resources<T>[R]['requiredFacts'] | Resources<T>[R]['requiredLoaders'],
] extends [never]
    ? never
    : R;

/**
 * Where a gate gets facts and rows. Every fact or loader a deny rule reads is required, so a gate can always deny;
 * the rest are optional, and an allow rule that needs one that's missing is `unknown`, so it doesn't hold.
 *
 * @template T - the policy's types
 */
export interface Sources<T extends PolicyTypes> {
    readonly facts: {
        readonly [N in Exclude<keyof T['viewerFacts'], T['requiredViewerFacts']>]?: Loader<
            T['viewerFacts'][N]
        >;
    } & {
        readonly [N in T['requiredViewerFacts'] & keyof T['viewerFacts']]: Loader<
            T['viewerFacts'][N]
        >;
    };
    readonly resources: {
        readonly [R in ResourceName<T> as Exclude<R, NeedsSources<T, R>>]?: Partial<
            ResourceSources<T, R>
        >;
    } & {
        readonly [R in ResourceName<T> as NeedsSources<T, R>]: ResourceSources<T, R>;
    };
}

/**
 * Options of `createGate`.
 *
 * @template T - the policy's types
 */
export interface GateOptions<T extends PolicyTypes> {
    readonly principal: Principal<T['subject'], ViewIdOf<T>>;
    /**
     * Milliseconds since the epoch, fixed for the gate: rules never read a clock.
     */
    readonly now: number;
    readonly sources: Sources<T>;
    /**
     * Receives every `unsafeBypass`, every unbounded service, and every call that ran a code rule. It may be async:
     * each call awaits it, so a sink that rejects (or throws) fails the call, and a bypass returns its rows only once
     * the entry is accepted. For an unbounded service, a sink that throws fails `createGate`, and one that rejects fails
     * every call.
     */
    readonly audit: (entry: AuditEntry<T['subject']>) => Promise<void> | void;
}

/**
 * Which views a call asks for, the same for every call. Rows are returned only when every view in `views` is allowed;
 * each `optional` view is reported as granted or not.
 *
 * @template Req - the names of the required views
 * @template Opt - the names of the optional views
 */
export interface Views<Req extends string, Opt extends string> {
    readonly views: readonly [Req, ...Req[]];
    readonly optional?: readonly Opt[];
}

/**
 * Checks every row before the app sees it (SPEC.md, "The gate"). One per request: it memoizes facts, rows and
 * verdicts for one principal at one `now`.
 *
 * @template T - the policy's types
 */
export interface Gate<T extends PolicyTypes> {
    /**
     * Returns the rows the principal may see, dropping the rest.
     */
    filter: <
        R extends ResourceName<T>,
        const Req extends ViewName<T, R>,
        const Opt extends ViewName<T, R> = never,
    >(
        resource: R,
        rows: readonly RowOf<T, R>[],
        views: Views<Req, Opt>
    ) => Promise<{
        readonly visible: readonly Viewed<T, R, Req, Opt>[];
        readonly deniedCount: number;
    }>;
    /**
     * Returns every row, or throws `LamassuDeniedError` when the principal may not see one.
     */
    require: <
        R extends ResourceName<T>,
        const Req extends ViewName<T, R>,
        const Opt extends ViewName<T, R> = never,
    >(
        resource: R,
        rows: readonly RowOf<T, R>[],
        views: Views<Req, Opt>
    ) => Promise<readonly Viewed<T, R, Req, Opt>[]>;
    /**
     * Loads one row by key and checks it. A row the principal may not see is reported as not found.
     */
    read: <
        R extends ResourceName<T>,
        const Req extends ViewName<T, R>,
        const Opt extends ViewName<T, R> = never,
    >(
        resource: R,
        key: KeyOf<T, R>,
        views: Views<Req, Opt>
    ) => Promise<
        { readonly found: false } | { readonly found: true; readonly value: Viewed<T, R, Req, Opt> }
    >;
    /**
     * Evaluates every rule for each row and view (required views, then optional ones), and returns the verdicts, row by
     * row. Decides as `filter` does.
     */
    explain: <
        R extends ResourceName<T>,
        const Req extends ViewName<T, R>,
        const Opt extends ViewName<T, R> = never,
    >(
        resource: R,
        rows: readonly RowOf<T, R>[],
        views: Views<Req, Opt>
    ) => Promise<readonly Verdict[]>;
    /**
     * Checks copies of rows (a cache, a search index) without loading the rows: only rules that give the same answer
     * on a stale copy run. A row is denied when a required view is; allowed when every required view is and every
     * optional one is decided; and otherwise returned as `recheck`, to read by key.
     */
    fromCopies: <
        R extends ResourceName<T>,
        const Req extends ViewName<T, R>,
        const Opt extends ViewName<T, R> = never,
    >(
        resource: R,
        copies: readonly RowOf<T, R>[],
        views: Views<Req, Opt>
    ) => Promise<{
        readonly allowed: readonly Viewed<T, R, Req, Opt>[];
        readonly denied: readonly KeyOf<T, R>[];
        readonly recheck: readonly KeyOf<T, R>[];
    }>;
    /**
     * Derives the scope of a request for some views (SPEC.md, "Scope"): a filter, as plain data, that holds for every
     * row the gate would allow, and for exactly those when `exact`. A translator turns it into a query for candidate
     * rows; the gate still decides each one. Loads the viewer facts it reads through the gate's memo.
     */
    scope: <R extends ResourceName<T>, const Req extends ViewName<T, R>>(
        resource: R,
        views: { readonly views: readonly [Req, ...Req[]] }
    ) => Promise<Scope>;
    /**
     * Returns the rows unchecked, and reports the bypass to the audit sink. For migrations and support tools.
     */
    unsafeBypass: <R extends ResourceName<T>>(
        resource: R,
        rows: readonly RowOf<T, R>[],
        options: { readonly reason: string }
    ) => Promise<readonly RowOf<T, R>[]>;
}

/**
 * Creates a gate for one request.
 *
 * @template T - the policy's types
 * @param policy - from `definePolicy`
 * @param options - principal, now, sources and audit sink
 * @returns the gate, typed by the policy
 * @throws {LamassuUsageError} for options that aren't valid, or sources missing for facts deny rules read
 */
export const createGate = <T extends PolicyTypes>(
    policy: Policy<T>,
    options: GateOptions<T>
): Gate<T> => createRuntimeGate(compiledOf(policy), options) as Gate<T> & RuntimeGate;

/**
 * Builds loaders over values held in memory, and a log of every call they get (SPEC.md, "Load log"). For tests,
 * examples and the test vectors: a key a row fact leaves out is unanswered, which fails the gate closed, and a fact
 * left out has no source.
 *
 * @template T - the policy's types
 * @param policy - from `definePolicy`
 * @param world - viewer fact values, and per resource its rows and each row fact's value by key
 * @returns sources for `createGate`, and the log their calls append to
 * @throws {LamassuUsageError} for a resource or fact the policy doesn't declare
 */
export const memorySources = <T extends PolicyTypes>(
    policy: Policy<T>,
    world: MemoryWorld
): { readonly sources: Sources<T>; readonly log: readonly LoadLogEntry[] } => {
    const { sources, log } = createMemorySources(compiledOf(policy), world);
    return { sources: sources as unknown as Sources<T>, log };
};
