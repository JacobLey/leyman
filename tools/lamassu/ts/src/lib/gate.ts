import type {
    CompiledCode,
    CompiledPolicy,
    CompiledResource,
    CompiledRule,
    CompiledView,
    TierEntry,
} from '#internal/lib/analyze.js';
import type { Cause, Env, LoadedFact, Partial, Unknown } from '#internal/lib/evaluate.js';
import type { Paging } from '#internal/lib/paging.js';
import type { Pair, Prepared, Row } from '#internal/lib/prepared.js';
import type { AuditEntry, Principal } from '#internal/lib/principal.js';
import type { Scope, Widened } from '#internal/lib/scope.js';
import type { RuntimeValue, TypeInfo } from '#internal/lib/types.js';
import type { Decision, Key, RuleResult, Verdict } from '#internal/lib/verdict.js';
import type {
    Applied,
    Applier,
    Approval,
    Authorized,
    AuthorizedMany,
} from '#internal/lib/write.js';
import {
    LamassuDeniedError,
    LamassuLoaderError,
    LamassuRowError,
    LamassuUsageError,
} from '#internal/lib/errors.js';
import { evaluate, isUnknown, isWaiting, unknownOf } from '#internal/lib/evaluate.js';
import { onlyFields, own } from '#internal/lib/own.js';
import { createPaging } from '#internal/lib/paging.js';
import { pick, shapeRow } from '#internal/lib/prepared.js';
import { checkPrincipal } from '#internal/lib/principal.js';
import { createScopeDeriver, scopeViewerFacts, staticViewWidening } from '#internal/lib/scope.js';
import { isBlank } from '#internal/lib/text.js';
import { checkValue } from '#internal/lib/types.js';
import { buildVerdict } from '#internal/lib/verdict.js';
import { allColumns, createWrites } from '#internal/lib/write.js';

/**
 * What loaders are told about the request.
 *
 * @template S - the policy's subject type
 */
export interface LoaderContext<S extends number | string = number | string> {
    /**
     * The user whose rights or boundary apply: a user, the user a delegated principal acts for, or the subject a service
     * acts about. `null` for an unbounded service.
     */
    readonly subject: S | null;
    readonly now: number;
}

/**
 * Where a gate gets facts and rows, as plain functions the app supplies. A loader answers every key it is
 * asked for, in order (`null` is an answer; a missing one is an error).
 */
export interface RuntimeSources {
    readonly facts?: Readonly<Record<string, (context: LoaderContext) => unknown>>;
    readonly resources?: Readonly<
        Record<
            string,
            {
                readonly load?: (keys: readonly Key[], context: LoaderContext) => unknown;
                readonly facts?: Readonly<
                    Record<string, (keys: readonly Key[], context: LoaderContext) => unknown>
                >;
            }
        >
    >;
}

/**
 * Options of `createGate`.
 */
export interface RuntimeGateOptions {
    readonly principal: Principal;
    /**
     * Milliseconds since the epoch, fixed for the gate. Rules never read a clock.
     */
    readonly now: number;
    readonly sources: RuntimeSources;
    readonly audit: (entry: AuditEntry) => Promise<void> | void;
    /**
     * How many loads one call may have in flight at once, where its loads don't depend on each other: a scope's viewer
     * facts. A positive safe integer, 1 when omitted.
     */
    readonly loadConcurrency?: number;
}

/**
 * Which views a call asks for: rows are returned only if every view in `views` is allowed, and each `optional` view is
 * reported as granted or not.
 */
export interface ViewRequest {
    readonly views: readonly string[];
    readonly optional?: readonly string[];
}

/**
 * The gate's untyped surface. `createGate` types it from the policy.
 */
export interface RuntimeGate {
    filter: (
        resource: string,
        rows: readonly Row[],
        views: ViewRequest
    ) => Promise<{ readonly visible: readonly Row[]; readonly deniedCount: number }>;
    require: (
        resource: string,
        rows: readonly Row[],
        views: ViewRequest
    ) => Promise<readonly Row[]>;
    read: (
        resource: string,
        key: Key,
        views: ViewRequest
    ) => Promise<{ readonly found: false } | { readonly found: true; readonly value: Row }>;
    explain: (
        resource: string,
        rows: readonly Row[],
        views: ViewRequest
    ) => Promise<readonly Verdict[]>;
    fromCopies: (
        resource: string,
        copies: readonly Row[],
        views: ViewRequest
    ) => Promise<{
        readonly allowed: readonly Row[];
        readonly denied: readonly Key[];
        readonly recheck: readonly Key[];
    }>;
    unsafeBypass: (
        resource: string,
        rows: readonly Row[],
        options: { readonly reason: string }
    ) => Promise<readonly Row[]>;
    scope: (resource: string, views: ViewRequest) => Promise<Scope>;
    fromKeys: (
        resource: string,
        keys: readonly unknown[],
        options: ViewRequest & { readonly mode: 'filter' | 'require' }
    ) => Promise<
        readonly Row[] | { readonly visible: readonly Row[]; readonly deniedCount: number }
    >;
    unsafeUncheckedAggregate: <A>(
        resource: string,
        options: { readonly reason: string },
        run: () => A | Promise<A>
    ) => Promise<A>;
    authorize: (resource: string, request: unknown) => Promise<Authorized>;
    authorizeMany: (resource: string, request: unknown) => Promise<AuthorizedMany>;
    apply: (approval: Approval, applier: Applier) => Promise<Applied>;
    unsafeRawWrite: <A>(
        resource: string,
        options: { readonly reason: string },
        run: () => A | Promise<A>
    ) => Promise<A>;
    page: Paging['page'];
    countVisible: Paging['countVisible'];
    countExact: Paging['countExact'];
}

interface RuleState extends RuleResult {
    /**
     * `null` until first evaluated.
     */
    value: Partial | null;
    outcome: RuleResult['outcome'];
    causes: readonly Cause[];
    missing: readonly string[];
}

interface Unit {
    readonly row: Prepared;
    readonly view: CompiledView;
    readonly denies: readonly RuleState[];
    readonly allows: readonly RuleState[];
    readonly unsafeDeny: boolean;
    readonly unsafeAllow: boolean;
    allowHeld: RuleState | null;
    /**
     * Set for every unit by the time its evaluation returns, which changes nothing of the unit afterwards: a verdict
     * is written from the unit only for the calls that return one.
     */
    decided: Decision | null;
}

const causeOrder: readonly Cause[] = ['missing-source', 'null', 'outside-scope'];

const isAnyRule = (): boolean => true;

interface Call {
    /**
     * Which rules decide besides deny rules: a write plays a service's subject's allow rules (SPEC.md, "Writes").
     */
    readonly play: Play;
    readonly code: Map<
        string,
        { readonly resource: string; readonly rule: string; readonly keys: Map<string, Key> }
    >;
}

const idOf = (values: readonly unknown[]): string => JSON.stringify(values);

const freeze = <T extends object>(value: T): T => Object.freeze(value);

/**
 * The id of some columns of a row, from the values rules read (a `bigint` as its number): how the gate tells keys
 * apart, so two encodings of one key share an id.
 *
 * @param resource - the row's resource
 * @param columns - the columns to read, such as its key or a fact's key
 * @param row - the row, or a key holding those columns
 * @returns their id, or `undefined` when a column holds neither null nor a value of its type
 */
export const columnsIdOf = (
    resource: CompiledResource,
    columns: readonly string[],
    row: Readonly<Record<string, unknown>>
): string | undefined => {
    try {
        return idOf(
            columns.map(column => {
                const value = own(row, column);
                // A null names no row, whatever the column's type: a fact key holding one matches none
                return value === null
                    ? null
                    : checkValue(resource.columns.get(column)!, value, message => {
                          throw new TypeError(message);
                      }).value;
            })
        );
    } catch {
        // The values are plain data, so a failed check is the one thing that throws here
        return undefined;
    }
};

/**
 * Whether a row fact is keyed by its resource's key columns, in their order: then a row's key is the fact's key, and its
 * key id the fact key's id.
 *
 * @param resource - the resource whose rows the fact is about
 * @param entry - the fact's tier
 * @returns whether its key columns are the resource's
 */
const isKeyedByRow = (resource: CompiledResource, entry: TierEntry & { kind: 'row' }): boolean =>
    entry.key.length === resource.key.length &&
    entry.key.every((column, index) => column === resource.key[index]);

/**
 * Whether a row's via values name no target row: one of them is null.
 *
 * @param entry - the delegation's tier
 * @param row - the delegating row
 * @returns whether a via value is null
 */
const isViaNull = (entry: TierEntry & { kind: 'visible' }, row: Prepared): boolean =>
    entry.via.some(column => row.values[column] === null);

/**
 * The id of the target row a delegating row names, from its via values: the id its standing is memoized under.
 *
 * @param entry - the delegation's tier
 * @param row - the delegating row, whose via values aren't null
 * @returns the target key's id
 */
const targetIdOf = (entry: TierEntry & { kind: 'visible' }, row: Prepared): string =>
    idOf(entry.via.map(column => row.values[column]));

/**
 * Which rules decide a view besides its deny rules: its allow rules, the resource's boundary rules (a service), or none (an
 * unbounded service).
 */
type Play = 'allow' | 'boundary' | 'unbounded';

// Checks that don't narrow, for arguments that are typed but may not match their types at run time
const isObject = (value: unknown): boolean =>
    typeof value === 'object' && value !== null && !Array.isArray(value);
const isList = (value: unknown): value is readonly unknown[] => Array.isArray(value);

const isRecord = (value: unknown): value is Row => isObject(value);

const factSource = (sources: RuntimeSources, name: string): unknown =>
    own(own(sources, 'facts'), name);
const resourceSource = (sources: RuntimeSources, resource: string, name: string): unknown =>
    own(own(own(sources, 'resources'), resource), name);
const rowFactSource = (sources: RuntimeSources, resource: string, name: string): unknown =>
    own(resourceSource(sources, resource, 'facts'), name);

/**
 * Checks a callback argument is a function, before anything is audited or spent.
 *
 * @template F - the function's type
 * @param value - the callback handed in
 * @param message - the usage error's message
 * @returns the callback, known to be callable
 * @throws {LamassuUsageError} when it isn't one
 */
const functionArgument = <F extends (...args: never[]) => unknown>(
    value: F,
    message: string
): F => {
    if (typeof value !== 'function') {
        throw new LamassuUsageError(message);
    }
    return value;
};

const playOf = (principal: Principal): Play => {
    if (principal.kind === 'service') {
        return 'boundary';
    }
    return principal.kind === 'unbounded-service' ? 'unbounded' : 'allow';
};

const resourceOf = (policy: CompiledPolicy, name: string): CompiledResource => {
    const resource = policy.resources.get(name);
    if (resource === undefined) {
        throw new LamassuUsageError(`The policy has no resource ${JSON.stringify(name)}`);
    }
    return resource;
};

const viewOf = (resource: CompiledResource, name: string): CompiledView => {
    const view = resource.views.get(name);
    if (view === undefined) {
        throw new LamassuUsageError(`${resource.name} has no view ${JSON.stringify(name)}`);
    }
    return view;
};

/**
 * Whether the gate can load a tier's fact: a viewer or row fact needs its loader, and a delegation the target
 * resource's `load`, unless it's a self-delegation.
 *
 * @param sources - what the gate was given
 * @param resource - the resource whose tier it is
 * @param entry - the tier
 * @returns whether it has a source
 */
const isProvided = (
    sources: RuntimeSources,
    resource: CompiledResource,
    entry: TierEntry
): boolean => {
    if (entry.kind === 'viewer') {
        return typeof factSource(sources, entry.name) === 'function';
    }
    if (entry.kind === 'row') {
        return typeof rowFactSource(sources, resource.name, entry.name) === 'function';
    }
    return entry.self || typeof resourceSource(sources, entry.resource, 'load') === 'function';
};

const duplicateOf = (names: readonly string[]): string | undefined =>
    names.find((name, index) => names.indexOf(name) !== index);

// The fields of a request that only asks for views
const viewFields: readonly string[] = ['optional', 'views'];

const viewRequest = (
    resource: CompiledResource,
    request: ViewRequest
): {
    readonly required: readonly CompiledView[];
    readonly optional: readonly CompiledView[];
} => {
    if (!isRecord(request) || !isList(request.views) || request.views.length === 0) {
        throw new LamassuUsageError(
            'views must name at least one required view ({ views: [...] }): with none, every row would be returned'
        );
    }
    const optionalNames = request.optional ?? [];
    if (!isList(optionalNames)) {
        throw new LamassuUsageError('views.optional must be an array of view names');
    }
    const duplicate = duplicateOf([...request.views, ...optionalNames]);
    if (duplicate !== undefined) {
        throw new LamassuUsageError(`View ${JSON.stringify(duplicate)} is asked for twice`);
    }
    return {
        required: request.views.map(name => viewOf(resource, name)),
        optional: optionalNames.map(name => viewOf(resource, name)),
    };
};

/**
 * Builds the error for a bad column of a row a resource loader returned: the loader broke its contract.
 *
 * @param resource - the resource whose loader returned the row
 * @returns the error builder `prepare` takes
 */
const loaderFail =
    (resource: CompiledResource) =>
    (column: string, message: string): Error =>
        new LamassuLoaderError(resource.name, `${column} ${message}`);

/**
 * Checks each member of an object of sources. A member that is `undefined` counts as absent, and isn't checked.
 *
 * @param value - `sources`, `sources.facts`, `sources.resources`, or a resource's sources
 * @param path - where it is in `sources`, for the error
 * @param check - throws for a name that isn't known, or a value that isn't valid there
 * @throws {LamassuUsageError} when it isn't an object
 */
const eachSource = (
    value: unknown,
    path: string,
    check: (name: string, source: unknown) => void
): void => {
    if (!isRecord(value)) {
        throw new LamassuUsageError(`${path} must be an object`);
    }
    for (const [name, source] of Object.entries(value)) {
        if (source !== undefined) {
            check(name, source);
        }
    }
};

const loaderAt = (source: unknown, path: string): void => {
    if (typeof source !== 'function') {
        throw new LamassuUsageError(`${path} must be a function`);
    }
};

/**
 * Checks the sources name only facts and resources the policy declares, each with a function: a name it doesn't
 * know is most likely a typo, which would leave the fact it was meant for without a source.
 *
 * @param policy - compiled policy
 * @param sources - what the gate was given, already known to be an object
 * @throws {LamassuUsageError} naming the first source that isn't valid
 */
const checkSources = (policy: CompiledPolicy, sources: object): void => {
    eachSource(sources, 'sources', (name, source) => {
        if (name === 'facts') {
            eachSource(source, 'sources.facts', (fact, loader) => {
                if (!policy.viewerFacts.has(fact)) {
                    throw new LamassuUsageError(
                        `sources.facts names ${JSON.stringify(fact)}, which isn't a viewer fact of the policy`
                    );
                }
                loaderAt(loader, `sources.facts.${fact}`);
            });
        } else if (name === 'resources') {
            eachSource(source, 'sources.resources', (resourceName, resourceSources) => {
                const resource = policy.resources.get(resourceName);
                if (resource === undefined) {
                    throw new LamassuUsageError(
                        `sources.resources names ${JSON.stringify(resourceName)}, which isn't a resource of the policy`
                    );
                }
                const at = `sources.resources.${resourceName}`;
                eachSource(resourceSources, at, (member, value) => {
                    if (member === 'load') {
                        loaderAt(value, `${at}.load`);
                    } else if (member === 'facts') {
                        eachSource(value, `${at}.facts`, (fact, loader) => {
                            if (!resource.rowFacts.has(fact)) {
                                throw new LamassuUsageError(
                                    `${at}.facts names ${JSON.stringify(fact)}, which isn't a row fact of ${resourceName}`
                                );
                            }
                            loaderAt(loader, `${at}.facts.${fact}`);
                        });
                    } else {
                        throw new LamassuUsageError(
                            `${at} may have only load and facts, not ${JSON.stringify(member)}`
                        );
                    }
                });
            });
        } else {
            throw new LamassuUsageError(
                `sources may have only facts and resources, not ${JSON.stringify(name)}`
            );
        }
    });
};

/**
 * Lists the sources a deny rule reads that the gate wasn't given.
 *
 * @param policy - compiled policy
 * @param sources - what the gate was given
 * @returns a description of each missing source, in policy order
 */
const missingSources = (policy: CompiledPolicy, sources: RuntimeSources): string[] => {
    const missing: string[] = [];
    for (const fact of policy.required.viewerFacts) {
        if (typeof factSource(sources, fact) !== 'function') {
            missing.push(`facts.${fact}`);
        }
    }
    for (const [resource, facts] of policy.required.rowFacts) {
        for (const fact of facts) {
            if (typeof rowFactSource(sources, resource, fact) !== 'function') {
                missing.push(`resources.${resource}.facts.${fact}`);
            }
        }
    }
    for (const resource of policy.required.loaders) {
        if (typeof resourceSource(sources, resource, 'load') !== 'function') {
            missing.push(`resources.${resource}.load`);
        }
    }
    return missing;
};

/**
 * Checks a call was handed a list of rows.
 *
 * @param rows - what the call was handed
 * @returns the same list
 * @throws {LamassuUsageError} when it isn't an array
 */
const rowList = (rows: unknown): readonly unknown[] => {
    if (!isList(rows)) {
        throw new LamassuUsageError('rows must be an array');
    }
    return rows;
};

/**
 * Reads the reason of an unsafe call, which the audit entry carries.
 *
 * @param call - the call's name, for the error
 * @param options - the call's options
 * @returns the non-blank reason string
 * @throws {LamassuUsageError} when there is no reason, or it is blank
 */
const unsafeReason = (call: string, options: unknown): string => {
    if (isRecord(options)) {
        onlyFields(options, call, ['reason']);
    }
    if (!isRecord(options) || typeof options.reason !== 'string' || isBlank(options.reason)) {
        throw new LamassuUsageError(`${call} needs a reason, which goes to the audit sink`);
    }
    return options.reason;
};

/**
 * How a call evaluates: `normal` stops at the first decision, `explain` evaluates every rule, and `copy` runs only
 * copy-safe rules.
 */
type Mode = 'copy' | 'explain' | 'normal';

/**
 * The columns deciding some views reads from a row: the key, and the columns of every deny, allow and boundary rule of the
 * views (whoever asks, so a row that works for one principal works for every one), including those of other views of
 * the same row they delegate to.
 *
 * @param resource - the row's resource
 * @param views - views to decide
 * @param evaluation - from copies, only copy-safe rules run
 * @returns the key columns first, then the rules' columns in declaration order
 */
const columnsFor = (
    resource: CompiledResource,
    views: readonly CompiledView[],
    evaluation: Mode
): Set<string> => {
    const columns = new Set(resource.key);
    for (const view of views) {
        // Every rule of the view, whoever asks: the rows a call needs never depend on the principal or its scope
        for (const rule of [...view.deny, ...view.allow, ...view.boundary]) {
            if (evaluation === 'copy' && !rule.copySafe) {
                continue;
            }
            for (const column of rule.columns) {
                columns.add(column);
            }
            for (const tier of rule.tiers) {
                const entry = resource.tiers[tier - 1]!;
                if (entry.kind !== 'visible' || !entry.self) {
                    continue;
                }
                const target = resource.views.get(entry.view)!;
                for (const column of columnsFor(resource, [target], 'normal')) {
                    columns.add(column);
                }
            }
        }
    }
    return columns;
};

/**
 * A rule no evaluation reached.
 *
 * @param rule - a deny rule or a rule in play
 * @returns a result with no outcome, which a verdict writes as `not-evaluated`
 */
const unevaluated = (rule: CompiledRule): RuleResult => ({
    rule,
    outcome: null,
    causes: [],
    missing: [],
});

const verdictOf = (resource: CompiledResource, unit: Unit): Verdict =>
    buildVerdict(
        { resource: resource.name, key: unit.row.key, view: unit.view.name },
        unit.decided!,
        unit.denies,
        unit.allows
    );

/**
 * The one empty set every row fact in a gate's memo that holds none reads as. Rules only look a set's elements up and
 * iterate them, and nothing but rules reads a row fact's value (a code rule is given the raw value, a frozen array of
 * its own), so nothing can add to it, or tell one key's from another's.
 */
const noElements: ReadonlySet<never> = new Set();

// A boolean fact as rules and code rules read it, the same for every key: its raw value is the boolean itself
const trueFact: LoadedFact = freeze({ value: true, raw: true });
const falseFact: LoadedFact = freeze({ value: false, raw: false });

/**
 * A row fact's value as the memo holds it: a boolean as `trueFact` or `falseFact`, and an empty set as `noElements`,
 * as many keys' facts hold one of them.
 *
 * @param fact - the value, checked
 * @returns the same value
 */
const memoized = (fact: LoadedFact): LoadedFact => {
    if (typeof fact.value === 'boolean') {
        return fact.value ? trueFact : falseFact;
    }
    return fact.value instanceof Set && fact.value.size === 0
        ? { value: noElements, raw: fact.raw }
        : fact;
};

/**
 * What a gate holds for a row fact's key: its value, or, until the load that asked for it succeeds, that load. A load
 * that fails stays, so every later call needing the key fails with it.
 */
type FactEntry = LoadedFact | Promise<void>;

/**
 * The value of a row fact's key, which only a load that succeeded gives it.
 *
 * @param entry - what the gate holds for the key
 * @returns the value, or `undefined` for a key not asked for, still loading, or whose load failed
 */
const settledOf = (entry: FactEntry | undefined): LoadedFact | undefined =>
    entry instanceof Promise ? undefined : entry;

/**
 * The value of a relational fact for a key matching no row: an empty set, a null record, or false.
 *
 * @param type - the fact's type, one that may be relational
 * @returns the value rules read, and the value a code rule is given
 */
const absentOf = (type: TypeInfo): LoadedFact => {
    if (type.kind === 'set') {
        return { value: noElements, raw: freeze([]) };
    }
    return type.kind === 'record' ? { value: null, raw: null } : falseFact;
};

/**
 * Copies the declared columns a loaded row has as own properties, reading each once, so the gate's memo holds a row
 * no later change to the loader's object reaches.
 *
 * @param resource - the row's resource
 * @param row - the row as the loader returned it
 * @returns the copy, arrays copied and frozen
 */
const copyColumns = (resource: CompiledResource, row: Row): Row => {
    const copy: Record<string, unknown> = {};
    for (const column of resource.columns.keys()) {
        if (!Object.hasOwn(row, column)) {
            continue;
        }
        const value = row[column];
        if (Array.isArray(value)) {
            copy[column] = freeze([...(value as unknown[])]);
        } else {
            copy[column] = value instanceof Date ? new Date(value) : value;
        }
    }
    return freeze(copy);
};

/**
 * Runs `task` once per item, with at most `limit` in flight. Tasks start in the items' order, each worker's first
 * synchronously, and the next as soon as one settles, so a loader is called in that order. Every task runs even after
 * one fails, and all settle before this rejects, so which tasks run doesn't depend on which fail and no rejection goes
 * unhandled. The failure is the first failing item's in order, not the first to fail in time, so it doesn't depend on
 * timing either (SPEC.md section 12).
 *
 * @param items - what to run the task for, in order
 * @param limit - the most tasks in flight at once, a positive integer
 * @param task - the work for one item
 * @rejects with the failure of the first item whose task failed
 */
const settleInOrder = async <T>(
    items: readonly T[],
    limit: number,
    task: (item: T) => Promise<void>
): Promise<void> => {
    let next = 0;
    let failure: { readonly index: number; readonly error: unknown } | undefined;
    const worker = async (): Promise<void> => {
        while (next < items.length) {
            const index = next;
            next++;
            try {
                await task(items[index]!);
            } catch (error) {
                if (failure === undefined || index < failure.index) {
                    failure = { index, error };
                }
            }
        }
    };
    await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
    if (failure !== undefined) {
        throw failure.error;
    }
};

/**
 * Creates a gate: one per request, for one principal at one `now` (SPEC.md, "The gate"). Facts, loaded rows and
 * delegation standings are memoized for the gate's lifetime and never shared with another gate; verdicts never are.
 *
 * @param policy - compiled policy
 * @param options - principal, now, sources, audit sink and load concurrency
 * @returns the gate's untyped surface
 * @throws {LamassuUsageError} for a principal, `now`, sources, audit sink or load concurrency that isn't valid
 */
export const createRuntimeGate = (
    policy: CompiledPolicy,
    options: RuntimeGateOptions
): RuntimeGate => {
    /**
     * What a delegation reads of the view it delegates to: true when allowed, false when definitely denied, and
     * otherwise unknown, with the causes.
     */
    type Standing = boolean | Unknown;
    if (!isObject(options)) {
        throw new LamassuUsageError('createGate needs options: { principal, now, sources, audit }');
    }
    const { principal: given, now, sources, audit, loadConcurrency = 1 } = options;
    if (!Number.isSafeInteger(now)) {
        throw new LamassuUsageError('now must be a safe integer: milliseconds since the epoch');
    }
    if (!Number.isSafeInteger(loadConcurrency) || loadConcurrency < 1) {
        throw new LamassuUsageError(
            'loadConcurrency must be a positive safe integer: how many loads one call may have in flight at once'
        );
    }
    if (typeof audit !== 'function') {
        throw new LamassuUsageError(
            'audit must be a function, which receives bypasses and unbounded services'
        );
    }
    if (!isObject(sources)) {
        throw new LamassuUsageError('sources must be an object');
    }
    checkSources(policy, sources);
    // From here on, only the principal's copy is read
    const { principal, scope, subject } = checkPrincipal(policy, given);
    const missing = missingSources(policy, sources);
    if (missing.length > 0) {
        throw new LamassuUsageError(
            `Missing sources for facts that deny rules read: ${missing.join(', ')}. Without them the gate couldn't deny, so it refuses to start`
        );
    }
    const play = playOf(principal);
    // A service writing about its subject writes no more than the subject may: it plays the subject's allow rules
    const writePlay: Play = play === 'boundary' ? 'allow' : play;
    const context: LoaderContext = { subject, now };
    // A sink that throws fails creation; one that rejects fails every call, each of which awaits it first. The
    // rejection is caught here and rethrown by each call, so a gate never called leaves none unhandled
    const creationAudit =
        principal.kind === 'unbounded-service'
            ? audit({ kind: 'unbounded-service', reason: principal.reason, principal, now })
            : undefined;
    const created = (async (): Promise<{ readonly error: unknown } | null> => {
        try {
            await creationAudit;
            return null;
        } catch (error) {
            return { error };
        }
    })();
    // Set once the gate applies a write: every call after that is refused (SPEC.md, "The gate")
    let isSpent = false;
    const live = (): void => {
        if (isSpent) {
            throw new LamassuUsageError(
                'This gate is spent: it applied a write, so anything after it needs a new gate'
            );
        }
    };
    const ready = async (): Promise<void> => {
        live();
        const failure = await created;
        if (failure !== null) {
            throw failure.error;
        }
    };
    const spend = async (): Promise<void> => {
        live();
        isSpent = true;
        const failure = await created;
        if (failure !== null) {
            throw failure.error;
        }
    };

    // Settled values, which rules read synchronously, and the loads asked for: a call needing a key another call is
    // loading awaits that load rather than asking again. Viewer facts and rows keep the two apart, by the same ids; a
    // row fact keeps one entry per key, as a gate holds one for every row and fact it decides on
    const viewerMemo = new Map<string, { readonly value: RuntimeValue; readonly raw: unknown }>();
    const viewerLoads = new Map<string, Promise<void>>();
    const factMemo = new Map<string, Map<string, FactEntry>>();
    /**
     * What the gate holds of a row fact, by key id.
     *
     * @param resource - the resource whose rows the fact is about
     * @param entry - the fact's tier
     * @returns the fact's memo, created empty the first time
     */
    const factMemoOf = (
        resource: CompiledResource,
        entry: TierEntry & { kind: 'row' }
    ): Map<string, FactEntry> => {
        const id = `${resource.name}.${entry.name}`;
        let memo = factMemo.get(id);
        if (memo === undefined) {
            memo = new Map();
            factMemo.set(id, memo);
        }
        return memo;
    };
    const rowMemo = new Map<string, Map<string, Row | null>>();
    const rowLoads = new Map<string, Map<string, Promise<void>>>();
    const loadsOf = (
        loads: Map<string, Map<string, Promise<void>>>,
        id: string
    ): Map<string, Promise<void>> => {
        let byKey = loads.get(id);
        if (byKey === undefined) {
            byKey = new Map();
            loads.set(id, byKey);
        }
        return byKey;
    };
    const visibleMemo = new Map<string, Standing>();
    /**
     * Whether a relational fact's key can match no row of its relation: a key column is null, or the relation matches
     * the subject and there is none (an unbounded service).
     *
     * @param entry - the fact's tier
     * @param row - the row whose key it is
     * @returns whether its value is the absent one
     */
    const isUnmatched = (entry: TierEntry & { kind: 'row' }, row: Prepared): boolean =>
        entry.relation !== null &&
        (entry.key.some(column => row.values[column] === null) ||
            (entry.relation === 'keyAndSubject' && subject === null));

    // Asked of the sources as given, on every read: the gate keeps no record of which sources exist. Deliberately so:
    // remembering the answers measured no gain (`nx run lamassu:bench`), and a gate serves one request, so there
    // would be nothing to keep fresh in exchange
    const isSourced = (resource: CompiledResource, entry: TierEntry): boolean =>
        isProvided(sources, resource, entry);
    const inPlay = (view: CompiledView, rules: Play): readonly CompiledRule[] => {
        if (rules === 'allow') {
            return view.allow;
        }
        return rules === 'boundary' ? view.boundary : [];
    };
    /**
     * The verdict for a key with no row: denied, by nothing but its absence, with no rule evaluated.
     *
     * @param resource - the resource the key names a row of
     * @param key - the key as handed in, checked
     * @param view - a required view, denied
     * @returns a definite denial at tier 0, decided by `not-found`
     */
    const notFoundVerdict = (resource: CompiledResource, key: Key, view: CompiledView): Verdict =>
        buildVerdict(
            { key, resource: resource.name, view: view.name },
            { decision: 'deny', decidedBy: { kind: 'not-found' }, definite: true, tier: 0 },
            view.deny.map(rule => unevaluated(rule)),
            inPlay(view, play).map(rule => unevaluated(rule))
        );

    /**
     * Reads the columns a set of rules needs from a row, checking each against its declared type.
     *
     * @param resource - the row's resource
     * @param row - row as handed in or loaded
     * @param columns - columns to read
     * @param fail - builds the error for a bad column
     * @returns the prepared row
     * @throws {LamassuRowError} for a row that isn't an object, and by default for a bad column
     */
    const prepare = (
        resource: CompiledResource,
        row: unknown,
        columns: ReadonlySet<string>,
        fail: (column: string, message: string) => Error = (column, message) =>
            new LamassuRowError(resource.name, column, message)
    ): Prepared => {
        if (!isRecord(row)) {
            // Through `fail`, so a key handed to `fromKeys` that isn't an object is the caller's usage error
            throw fail('*', 'must be an object');
        }
        const values: Record<string, RuntimeValue> = {};
        const snapshot: Record<string, unknown> = {};
        // Each column is read once: everything after this reads the snapshot
        for (const column of columns) {
            const checked = checkValue(
                resource.columns.get(column)!,
                Object.hasOwn(row, column) ? row[column] : undefined,
                message => {
                    throw fail(column, message);
                }
            );
            values[column] = checked.value;
            snapshot[column] = checked.raw;
        }
        const key: Record<string, unknown> = {};
        for (const column of resource.key) {
            key[column] = values[column];
        }
        return {
            key: freeze(key),
            keyId: idOf(resource.key.map(column => values[column])),
            snapshot: freeze(snapshot),
            values,
        };
    };
    /**
     * Checks a key handed in: an object of exactly the key columns, each of its type.
     *
     * @param resource - the resource it is a key of
     * @param key - the key as handed in
     * @param call - the call's name, for the error
     * @returns the key, prepared
     * @throws {LamassuUsageError} for a key that isn't valid
     */
    const checkKey = (resource: CompiledResource, key: unknown, call: string): Prepared => {
        if (!isRecord(key)) {
            throw new LamassuUsageError(
                `${call} needs a key object: { ${resource.key.join(', ')} }`
            );
        }
        for (const column of Object.keys(key)) {
            if (!resource.key.includes(column)) {
                throw new LamassuUsageError(`${column} isn't a key column of ${resource.name}`);
            }
        }
        return prepare(
            resource,
            key,
            new Set(resource.key),
            (column, message) => new LamassuUsageError(`key ${column} ${message}`)
        );
    };
    /**
     * Awaits the loads of some keys, each started by this call or another.
     *
     * @param loads - a loader's loads, by key id
     * @param keyIds - the keys needed, each already asked for
     */
    const awaitLoads = async (
        loads: ReadonlyMap<string, Promise<void>>,
        keyIds: Iterable<string>
    ): Promise<void> => {
        const pending = new Set<Promise<void>>();
        for (const keyId of keyIds) {
            pending.add(loads.get(keyId)!);
        }
        await Promise.all(pending);
    };

    /**
     * Calls a viewer fact's loader, once per gate: a call asking while another loads it awaits that load.
     *
     * @param entry - the fact's tier
     * @rejects {LamassuLoaderError} for a value of the wrong type
     */
    const loadViewerFact = async (entry: {
        readonly name: string;
        readonly type: TypeInfo;
    }): Promise<void> => {
        let pending = viewerLoads.get(entry.name);
        if (pending === undefined) {
            const loader = factSource(sources, entry.name) as (context: LoaderContext) => unknown;
            pending = (async () => {
                const checked = checkValue(entry.type, await loader(context), message => {
                    throw new LamassuLoaderError(entry.name, message);
                });
                viewerMemo.set(entry.name, checked);
            })();
            viewerLoads.set(entry.name, pending);
        }
        await pending;
    };

    /**
     * Calls a batched loader, checking it answered every key in order.
     *
     * @param name - loader's name, for errors
     * @param loader - the app's function
     * @param keys - keys to ask for, each once
     * @returns one answer per key
     * @rejects {LamassuLoaderError} when the answers aren't one per key
     */
    const callLoader = async (
        name: string,
        loader: (keys: readonly Key[], context: LoaderContext) => unknown,
        keys: readonly Key[]
    ): Promise<readonly unknown[]> => {
        const answers = await loader(keys, context);
        if (!Array.isArray(answers)) {
            throw new LamassuLoaderError(
                name,
                'must return an array, with one answer per key, in order'
            );
        }
        for (const [index, key] of keys.entries()) {
            if (answers[index] === undefined) {
                throw new LamassuLoaderError(
                    name,
                    `didn't answer key ${JSON.stringify(key)} (null is an answer; a missing one fails closed)`
                );
            }
        }
        if (answers.length > keys.length) {
            throw new LamassuLoaderError(
                name,
                `returned ${answers.length} answers for ${keys.length} keys`
            );
        }
        return answers as readonly unknown[];
    };

    /**
     * Calls a row fact's loader for the distinct keys of some rows that no call has asked for yet, in the order of the
     * rows, and awaits every key the rows need, including those another call is loading.
     *
     * @param resource - the rows' resource
     * @param entry - the fact's tier
     * @param rows - rows needing the fact
     * @rejects {LamassuLoaderError} for answers that aren't one per key, or a value of the wrong type
     */
    const loadRowFact = async (
        resource: CompiledResource,
        entry: TierEntry & { kind: 'row' },
        rows: readonly Prepared[]
    ): Promise<void> => {
        const id = `${resource.name}.${entry.name}`;
        const memo = factMemoOf(resource, entry);
        const pending = new Set<Promise<void>>();
        const wanted = new Map<string, Key>();
        const isRowKey = isKeyedByRow(resource, entry);
        for (const row of rows) {
            const keyId = isRowKey ? row.keyId : idOf(entry.key.map(column => row.values[column]));
            if (isUnmatched(entry, row)) {
                // A null key matches no row of the relation, as `NULL = x` never holds in SQL: the absent value,
                // without asking the loader (SPEC.md, "Load order and memo")
                memo.set(keyId, absentOf(entry.type));
                continue;
            }
            const held = memo.get(keyId);
            if (held === undefined) {
                if (!wanted.has(keyId)) {
                    wanted.set(keyId, isRowKey ? row.key : freeze(pick(row.values, entry.key)));
                }
            } else if (settledOf(held) === undefined) {
                // Asked for and not settled, so what is held is the load, in flight or failed
                pending.add(held as Promise<void>);
            }
        }
        if (wanted.size > 0) {
            const loader = rowFactSource(sources, resource.name, entry.name) as (
                keys: readonly Key[],
                context: LoaderContext
            ) => unknown;
            const batch = (async () => {
                const answers = await callLoader(id, loader, wanted.values().toArray());
                const keyIds = wanted.keys().toArray();
                const facts = keyIds.map((keyId, index) =>
                    memoized(
                        checkValue(entry.type, answers[index], message => {
                            throw new LamassuLoaderError(id, `key ${keyId}: ${message}`);
                        })
                    )
                );
                // Only once every answer is checked: one bad answer fails the whole batch, so its valid keys must go
                // on holding the failed load
                for (const [index, keyId] of keyIds.entries()) {
                    memo.set(keyId, facts[index]!);
                }
            })();
            pending.add(batch);
            for (const keyId of wanted.keys()) {
                memo.set(keyId, batch);
            }
        }
        await Promise.all(pending);
    };

    /**
     * Loads rows by key through the resource's loader, memoized for the gate: keys another call is loading are awaited,
     * not asked again.
     *
     * @param resource - resource the keys are of
     * @param keys - keys to load, by id
     * @returns each key's row, or `null` when it doesn't exist
     * @rejects {LamassuUsageError} when the resource has no loader
     * @rejects {LamassuLoaderError} for answers that aren't one per key, or a row of another key
     */
    const loadRows = async (
        resource: CompiledResource,
        keys: ReadonlyMap<string, Key>
    ): Promise<ReadonlyMap<string, Row | null>> => {
        const loads = loadsOf(rowLoads, resource.name);
        let memo = rowMemo.get(resource.name);
        if (memo === undefined) {
            memo = new Map();
            rowMemo.set(resource.name, memo);
        }
        const settled = memo;
        const wanted = [...keys].filter(([keyId]) => !loads.has(keyId));
        if (wanted.length > 0) {
            const loader = resourceSource(sources, resource.name, 'load') as
                | ((keys: readonly Key[], context: LoaderContext) => unknown)
                | undefined;
            if (typeof loader !== 'function') {
                throw new LamassuUsageError(
                    `No loader for ${resource.name} (sources.resources.${resource.name}.load)`
                );
            }
            const batch = (async () => {
                const answers = await callLoader(
                    resource.name,
                    loader,
                    wanted.map(([, key]) => key)
                );
                for (const [index, [keyId, key]] of wanted.entries()) {
                    const answer = answers[index];
                    const row = isRecord(answer) ? copyColumns(resource, answer) : answer;
                    if (
                        row !== null &&
                        (!isRecord(row) || columnsIdOf(resource, resource.key, row) !== keyId)
                    ) {
                        throw new LamassuLoaderError(
                            resource.name,
                            `answered key ${JSON.stringify(key)} with a row of another key`
                        );
                    }
                    settled.set(keyId, row);
                }
            })();
            for (const [keyId] of wanted) {
                loads.set(keyId, batch);
            }
        }
        await awaitLoads(loads, keys.keys());
        return new Map(
            keys.keys().map(keyId => [keyId, settled.get(keyId) as Row | null] as const)
        );
    };

    const targetKey = (
        entry: TierEntry & { kind: 'visible' },
        row: Prepared
    ): { readonly id: string; readonly key: Key } => {
        const values = entry.via.map(column => row.values[column]);
        const target = policy.resources.get(entry.resource)!;
        return {
            id: idOf(values),
            key: freeze(
                Object.fromEntries(target.key.map((column, index) => [column, values[index]]))
            ),
        };
    };

    /**
     * Evaluates rows of one resource for some views, in tiers (SPEC.md, "Deciding a row and view").
     *
     * @param resource - resource the rows are of
     * @param pairs - each prepared row and the view to decide for it
     * @param evaluation - normal (stops at the first decision), explain (evaluates every rule) or copy
     * @param call - the public call this evaluation is part of
     * @param isSettling - for a delegation: whether units denied on unknowns keep being evaluated (SPEC.md, "Settling")
     * @returns the units, in the order of the pairs
     * @rejects {LamassuLoaderError} when a loader breaks its contract
     */
    const run = async (
        resource: CompiledResource,
        pairs: readonly Pair[],
        evaluation: Mode,
        call: Call,
        isSettling = false
    ): Promise<Unit[]> => {
        const isExplain = evaluation === 'explain';
        const isCopy = evaluation === 'copy';
        const selfVisible = new Map<number, Map<Prepared, Standing>>();
        const units: Unit[] = [];
        const active: Unit[] = [];
        for (const { row, view } of pairs) {
            const allowRules = inPlay(view, call.play);
            const state = (rule: CompiledRule): RuleState => ({
                outcome: isCopy && !rule.copySafe ? 'needs-fresh-row' : null,
                value: null,
                causes: [],
                missing: [],
                rule,
            });
            const unit: Unit = {
                denies: view.deny.map(rule => state(rule)),
                allows: allowRules.map(rule => state(rule)),
                unsafeDeny: isCopy && view.deny.some(rule => !rule.copySafe),
                unsafeAllow: isCopy && allowRules.some(rule => !rule.copySafe),
                allowHeld: null,
                decided: null,
                row,
                view,
            };
            units.push(unit);
            if (scope !== null && !scope.has(view.id)) {
                unit.decided = {
                    decision: 'deny',
                    decidedBy: { kind: 'outside-scope' },
                    definite: false,
                    tier: 0,
                };
                for (const rule of [...unit.denies, ...unit.allows]) {
                    rule.outcome = 'outside-scope';
                }
                continue;
            }
            active.push(unit);
        }

        let tier = 0;
        // Each row fact's memo, by tier, so a fact read finds its memo without building its name
        const factMemos = resource.tiers.map(entry =>
            entry.kind === 'row' ? factMemoOf(resource, entry) : undefined
        );
        // The tiers of row facts keyed by the row's key, whose key id is the row's
        const rowKeyed = new Set(
            resource.tiers
                .keys()
                .filter(index => {
                    const entry = resource.tiers[index]!;
                    return entry.kind === 'row' && isKeyedByRow(resource, entry);
                })
                .map(index => index + 1)
        );
        const factOf = (row: Prepared, factTier: number): LoadedFact | Unknown | undefined => {
            const entry = resource.tiers[factTier - 1]!;
            // What needs no load holds at every tier: a null via value, a view outside scope, a missing source
            if (entry.kind === 'visible') {
                if (isViaNull(entry, row)) {
                    return falseFact;
                }
                if (scope !== null && !scope.has(`${entry.resource}.${entry.view}`)) {
                    return unknownOf(['outside-scope']);
                }
            }
            if (!isSourced(resource, entry)) {
                return unknownOf(['missing-source'], [factTier]);
            }
            if (factTier > tier) {
                return undefined;
            }
            if (entry.kind === 'viewer') {
                return viewerMemo.get(entry.name);
            }
            if (entry.kind === 'row') {
                const keyId = rowKeyed.has(factTier)
                    ? row.keyId
                    : idOf(entry.key.map(column => row.values[column]));
                return settledOf(factMemos[factTier - 1]!.get(keyId));
            }
            const standing = entry.self
                ? selfVisible.get(factTier)?.get(row)
                : visibleMemo.get(
                      `${call.play}:${entry.resource}.${entry.view}:${targetIdOf(entry, row)}`
                  );
            if (standing === undefined || isUnknown(standing)) {
                return standing;
            }
            return standing ? trueFact : falseFact;
        };
        const env = (row: Prepared): Env => ({
            ...(row.after !== undefined && { after: row.after }),
            row: row.values,
            rawRow: row.snapshot,
            fact: (factTier: number) => factOf(row, factTier),
            onCode: (code: CompiledCode) => {
                const id = `${code.resource}.${code.name}`;
                let use = call.code.get(id);
                if (use === undefined) {
                    use = { resource: code.resource, rule: code.name, keys: new Map() };
                    call.code.set(id, use);
                }
                use.keys.set(row.keyId, row.key);
            },
            now,
            subject,
        });
        /**
         * Whether a unit is a delegation's, denied on unknowns, and not yet known to be definitely denied: it keeps being
         * evaluated, since `visible` reads the difference.
         *
         * @param unit - a unit of this evaluation
         * @returns whether it is still settling
         */
        const isUnsettled = (unit: Unit): boolean =>
            isSettling && unit.decided?.decision === 'deny' && !unit.decided.definite;
        /**
         * Whether every rule in play could still be definitely false, which would make a denial definite.
         *
         * @param unit - a decided unit of this evaluation
         * @returns whether it could
         */
        const isRefutable = (unit: Unit): boolean =>
            call.play !== 'unbounded' &&
            unit.allows.every(rule => rule.outcome === null || rule.outcome === 'no');
        /**
         * Whether a unit has a relevant rule passing a test: a rule still pending that the unit's evaluation would
         * evaluate again. Every rule in explain mode; until decided, the deny rules and, until one held, the rules in
         * play; while settling, the deny rules and, while it could still be refuted, the rules in play.
         *
         * @param unit - a unit of this evaluation
         * @param isWanted - what else the rule must pass
         * @returns whether one does
         */
        const hasRelevant = (unit: Unit, isWanted: (rule: RuleState) => boolean): boolean => {
            const isPassing = (rules: readonly RuleState[]): boolean =>
                rules.some(rule => rule.outcome === null && isWanted(rule));
            if (isExplain) {
                return isPassing(unit.denies) || isPassing(unit.allows);
            }
            if (unit.decided === null) {
                return (
                    isPassing(unit.denies) || (unit.allowHeld === null && isPassing(unit.allows))
                );
            }
            if (isUnsettled(unit)) {
                return isPassing(unit.denies) || (isRefutable(unit) && isPassing(unit.allows));
            }
            return false;
        };
        const isWaitingOnTier = (rule: RuleState): boolean =>
            rule.value !== null && isWaiting(rule.value) && rule.value.deps.has(tier);
        /**
         * Evaluates a rule again with the facts now available: when it was never evaluated, or it waits on this tier.
         *
         * @param rule - the rule's state, updated in place
         * @param rowEnv - what the row can read
         * @returns its outcome afterwards
         */
        const reevaluate = (rule: RuleState, rowEnv: Env): RuleState['outcome'] => {
            if (rule.value !== null && !(isWaiting(rule.value) && rule.value.deps.has(tier))) {
                return rule.outcome;
            }
            const value = evaluate(rule.rule.condition, rowEnv);
            rule.value = value;
            if (value === true) {
                rule.outcome = rule.rule.kind === 'deny' ? 'deny' : 'allow';
            } else if (value === false) {
                rule.outcome = 'no';
            } else if (isUnknown(value)) {
                rule.outcome = 'unknown';
                rule.causes = causeOrder.filter(cause => value.causes.has(cause));
                rule.missing = [...value.missing]
                    .toSorted((a, b) => a - b)
                    .map(dep => resource.tiers[dep - 1]!.name);
            }
            return rule.outcome;
        };
        const allowed = (unit: Unit): Decision => {
            if (unit.unsafeDeny) {
                return {
                    decision: 'recheck',
                    decidedBy: { kind: 'needs-fresh-row' },
                    definite: false,
                    tier,
                };
            }
            const held = unit.allowHeld;
            return {
                decision: 'allow',
                decidedBy:
                    held === null
                        ? { kind: 'unbounded-service' }
                        : { kind: held.rule.kind as 'allow' | 'boundary', rule: held.rule.name },
                definite: true,
                tier,
            };
        };
        const step = (unit: Unit): void => {
            const rowEnv = env(unit.row);
            for (const rule of unit.denies) {
                if (
                    rule.outcome === null &&
                    (isExplain || unit.decided === null || isUnsettled(unit))
                ) {
                    reevaluate(rule, rowEnv);
                }
            }
            if (unit.decided === null) {
                // An unknown deny rule holds too; one that definitely holds names the decision when there is one
                const held =
                    unit.denies.find(rule => rule.outcome === 'deny') ??
                    unit.denies.find(rule => rule.outcome === 'unknown');
                if (held !== undefined) {
                    unit.decided = {
                        decision: 'deny',
                        decidedBy: { kind: 'deny', rule: held.rule.name },
                        definite: held.outcome === 'deny',
                        tier,
                    };
                }
            }
            // Only while choosing does a rule that holds become the one that held; explain evaluates the rest anyway
            const isChoosing = unit.decided === null && unit.allowHeld === null;
            for (const rule of unit.allows) {
                if (rule.outcome !== null) {
                    continue;
                }
                if (isExplain || (isChoosing && unit.allowHeld === null)) {
                    const outcome = reevaluate(rule, rowEnv);
                    if (isChoosing && outcome === 'allow' && unit.allowHeld === null) {
                        unit.allowHeld = rule;
                    }
                } else if (isUnsettled(unit) && isRefutable(unit)) {
                    reevaluate(rule, rowEnv);
                }
            }
            if (unit.decided !== null) {
                if (
                    isUnsettled(unit) &&
                    (unit.denies.some(rule => rule.outcome === 'deny') ||
                        (call.play !== 'unbounded' &&
                            unit.allows.every(rule => rule.outcome === 'no')))
                ) {
                    unit.decided = { ...unit.decided, definite: true };
                }
                return;
            }
            const isPendingDeny = unit.denies.some(rule => rule.outcome === null);
            if (call.play === 'unbounded' || unit.allowHeld !== null) {
                if (!isPendingDeny) {
                    unit.decided = allowed(unit);
                }
            } else if (unit.allows.every(rule => rule.outcome !== null)) {
                if (!unit.unsafeAllow) {
                    unit.decided = {
                        decision: 'deny',
                        decidedBy: { kind: 'no-allow' },
                        definite: unit.allows.every(rule => rule.outcome === 'no'),
                        tier,
                    };
                } else if (!isPendingDeny) {
                    unit.decided = {
                        decision: 'recheck',
                        decidedBy: { kind: 'needs-fresh-row' },
                        definite: false,
                        tier,
                    };
                }
            }
        };

        for (const unit of active) {
            step(unit);
        }
        let open = active.filter(unit => hasRelevant(unit, isAnyRule));
        for (tier = 1; tier <= resource.tiers.length && open.length > 0; tier++) {
            const entry = resource.tiers[tier - 1]!;
            const needing = new Set<Prepared>();
            for (const unit of open) {
                if (hasRelevant(unit, isWaitingOnTier)) {
                    needing.add(unit.row);
                }
            }
            if (needing.size > 0 && isSourced(resource, entry)) {
                // eslint-disable-next-line @typescript-eslint/no-use-before-define -- run and load recurse into each other through delegations
                await load(resource, entry, tier, needing.values().toArray(), selfVisible, call);
            }
            for (const unit of open) {
                step(unit);
            }
            open = open.filter(unit => hasRelevant(unit, isAnyRule));
        }

        return units;
    };

    /**
     * What a delegation reads of a decided unit: true when allowed, false when definitely denied, and otherwise unknown
     * with the causes of its unknown rules.
     *
     * @param unit - a unit of a settling evaluation
     * @returns its standing
     */
    const standingOf = (unit: Unit): Standing => {
        if (unit.decided!.decision === 'allow') {
            return true;
        }
        if (unit.decided!.definite) {
            return false;
        }
        return unknownOf([...unit.denies, ...unit.allows].flatMap(rule => rule.causes));
    };

    /**
     * Loads a tier's fact for the rows that need it. A delegation decides the target view in a nested evaluation: of
     * the rows themselves for a self-delegation, or of the target rows loaded by key, recording each key's result.
     *
     * @param resource - the rows' resource
     * @param entry - the tier's fact
     * @param tier - the tier's number, which self-delegation results are recorded under
     * @param rows - rows needing it
     * @param selfVisible - the evaluation's self-delegation standings, by tier, to record into
     * @param call - the public call this load is part of
     * @rejects {LamassuLoaderError} when a loader breaks its contract
     */
    const load = async (
        resource: CompiledResource,
        entry: TierEntry,
        tier: number,
        rows: readonly Prepared[],
        selfVisible: Map<number, Map<Prepared, Standing>>,
        call: Call
    ): Promise<void> => {
        if (entry.kind === 'viewer') {
            await loadViewerFact(entry);
            return;
        }
        if (entry.kind === 'row') {
            await loadRowFact(resource, entry, rows);
            return;
        }
        const target = policy.resources.get(entry.resource)!;
        const view = target.views.get(entry.view)!;
        const columns = columnsFor(target, [view], 'normal');
        if (entry.self) {
            const units = await run(
                target,
                rows.map(row => ({ row: prepare(target, row.snapshot, columns), view })),
                'normal',
                call,
                true
            );
            selfVisible.set(
                tier,
                new Map(rows.map((row, index) => [row, standingOf(units[index]!)]))
            );
            return;
        }
        // Only rows waiting on the delegation are here, so their via values aren't null. A target whose standing an
        // earlier call recorded isn't decided again, so its code rules don't run again (SPEC.md, "Audit")
        const keys = new Map<string, Key>();
        for (const row of rows) {
            const key = targetKey(entry, row);
            if (!visibleMemo.has(`${call.play}:${view.id}:${key.id}`)) {
                keys.set(key.id, key.key);
            }
        }
        if (keys.size === 0) {
            return;
        }
        const loaded = await loadRows(target, keys);
        const found = loaded
            .entries()
            .filter((pair): pair is [string, Row] => pair[1] !== null)
            .toArray();
        const units = await run(
            target,
            found.map(([, row]) => ({
                row: prepare(target, row, columns, loaderFail(target)),
                view,
            })),
            'normal',
            call,
            true
        );
        for (const keyId of keys.keys()) {
            visibleMemo.set(`${call.play}:${view.id}:${keyId}`, false);
        }
        for (const [index, [keyId]] of found.entries()) {
            visibleMemo.set(`${call.play}:${view.id}:${keyId}`, standingOf(units[index]!));
        }
    };

    /**
     * Writes a call's code-rule entries to the audit sink, one at a time, in order.
     *
     * @param call - the public call
     * @rejects {unknown} what the sink rejects with
     */
    const flush = async (call: Call): Promise<void> => {
        for (const use of call.code.values()) {
            await audit({
                kind: 'code-rule',
                resource: use.resource,
                rule: use.rule,
                keys: freeze(use.keys.values().toArray()),
                principal,
                now,
            });
        }
    };

    /**
     * Runs one public call: prepares the rows, evaluates, and reports code rules to the audit sink.
     *
     * @param resource - resource the rows are of
     * @param rows - rows as handed in
     * @param views - views to decide
     * @param evaluation - normal, explain or copy
     * @param fail - builds the error for a bad column, a row error by default
     * @param isAdmitted - which rows to decide, given each row's values once every row is prepared: every row by default
     * @returns the rows decided, prepared, and their units row by row, view by view
     * @rejects {LamassuUsageError} when rows isn't an array
     * @rejects {LamassuRowError} for a bad row
     */
    const decide = async (
        resource: CompiledResource,
        rows: readonly unknown[],
        views: readonly CompiledView[],
        evaluation: Mode,
        fail?: (column: string, message: string) => Error,
        isAdmitted: (values: Row) => boolean = () => true
    ): Promise<{ readonly prepared: readonly Prepared[]; readonly units: readonly Unit[] }> => {
        rowList(rows);
        const columns = columnsFor(resource, views, evaluation);
        for (const view of views) {
            for (const column of view.columns) {
                columns.add(column);
            }
        }
        // Every row is checked before any is admitted, so a bad row fails the call whatever `isAdmitted` says
        const prepared = rows
            .map(row => prepare(resource, row, columns, fail))
            .filter(row => isAdmitted(row.values));
        const call: Call = { play, code: new Map() };
        try {
            return {
                prepared,
                units: await run(
                    resource,
                    prepared.flatMap(row => views.map(view => ({ row, view }))),
                    evaluation,
                    call
                ),
            };
        } finally {
            // Also when the evaluation failed: a code rule that ran is audited. A sink that rejects fails the call
            await flush(call);
        }
    };

    /**
     * Builds the value a caller gets for a row: the key and every required view's columns as fields, and each optional
     * view as granted (with its columns) or not.
     *
     * @param row - prepared row
     * @param mine - the row's units, required views first
     * @param required - how many views are required
     * @returns the row, or `null` when a required view was denied
     */
    const output = (row: Prepared, mine: readonly Unit[], required: number): Row | null => {
        if (mine.slice(0, required).some(unit => unit.decided!.decision !== 'allow')) {
            return null;
        }
        return shapeRow(
            row,
            mine.slice(0, required).map(unit => unit.view),
            mine.slice(required).map(unit => ({
                view: unit.view,
                granted: unit.decided!.decision === 'allow',
            }))
        );
    };

    const gated = async (
        resourceName: string,
        rows: readonly Row[],
        request: ViewRequest,
        fail?: (column: string, message: string) => Error,
        isAdmitted?: (values: Row) => boolean
    ): Promise<{
        readonly keys: readonly Key[];
        readonly values: readonly Row[];
        readonly results: readonly (Row | null)[];
        readonly units: readonly Unit[];
        readonly required: number;
        readonly views: number;
    }> => {
        const resource = resourceOf(policy, resourceName);
        const { required, optional } = viewRequest(resource, request);
        const views = [...required, ...optional];
        const { prepared, units } = await decide(resource, rows, views, 'normal', fail, isAdmitted);
        return {
            keys: prepared.map(row => row.key),
            values: prepared.map(row => row.values),
            results: prepared.map((row, index) =>
                output(
                    row,
                    units.slice(index * views.length, (index + 1) * views.length),
                    required.length
                )
            ),
            required: required.length,
            views: views.length,
            units,
        };
    };

    /**
     * Loads rows by key, reading only `columns` of what was handed in (the key, and a page's order columns), and gates
     * the rows found.
     *
     * @param resource - the rows' resource
     * @param keys - objects holding a key, any other field ignored
     * @param request - the views asked for
     * @param fail - the error for a key that isn't valid
     * @param columns - the columns read of each object, the key's among them
     * @param isAdmitted - which keys to load and decide, given each key's values once every key is checked: every key by
     * default
     * @returns each key admitted, checked, with the values read, its row (or `null` when it has none), and the gated
     * rows of those found
     */
    const gatedByKeys = async (
        resource: CompiledResource,
        keys: readonly unknown[],
        request: ViewRequest,
        fail: (column: string, message: string) => Error,
        columns: readonly string[] = resource.key,
        isAdmitted: (values: Row) => boolean = () => true
    ): Promise<{
        readonly keys: readonly Key[];
        readonly values: readonly Row[];
        readonly found: readonly (Row | null)[];
        readonly gated: Awaited<ReturnType<typeof gated>>;
    }> => {
        // Only these are read: anything else a query returned may belong to another row
        const prepared = keys
            .map(key => prepare(resource, key, new Set(columns), fail))
            .filter(key => isAdmitted(key.values));
        const loaded = await loadRows(resource, new Map(prepared.map(key => [key.keyId, key.key])));
        const found = prepared.map(key => loaded.get(key.keyId) as Row | null);
        return {
            found,
            keys: prepared.map(key => key.key),
            values: prepared.map(key => key.values),
            gated: await gated(
                resource.name,
                found.filter((row): row is Row => row !== null),
                request,
                loaderFail(resource)
            ),
        };
    };

    const writes = createWrites({
        policy,
        ready,
        spend,
        prepare,
        loadRows: async (resource, keys) => {
            const loaded = await loadRows(resource, new Map(keys.map(key => [key.keyId, key.key])));
            return keys.map(key => {
                const row = loaded.get(key.keyId) as Row | null;
                // A row written is decided on whole, and the approval holds every column
                return row === null
                    ? null
                    : prepare(resource, row, allColumns(resource), loaderFail(resource));
            });
        },
        checkKey: (resource, key) => checkKey(resource, key, 'key'),
        evaluation: () => {
            const call: Call = { play: writePlay, code: new Map() };
            return {
                decide: async (resource, pairs) => {
                    const units = await run(resource, pairs, 'normal', call);
                    return {
                        decisions: units.map(unit => unit.decided!.decision),
                        verdictOf: index => verdictOf(resource, units[index]!),
                    };
                },
                finish: async () => flush(call),
            };
        },
    });

    /**
     * Checks a read call's resource, then that its request has only the fields the call takes (SPEC.md section 7.3).
     * A request that isn't an object is left to the views' check, which says what it needs.
     *
     * @param resourceName - the resource asked for
     * @param request - the request as handed in
     * @param call - the call, for the error
     * @param fields - the fields it may have, in code-unit order
     * @returns the resource, as compiled
     * @throws {LamassuUsageError} for an unknown resource, or a field the call doesn't take
     */
    const readRequest = (
        resourceName: string,
        request: unknown,
        call: string,
        fields: readonly string[] = viewFields
    ): CompiledResource => {
        const resource = resourceOf(policy, resourceName);
        if (isRecord(request)) {
            onlyFields(request, call, fields);
        }
        return resource;
    };

    const gate: Omit<RuntimeGate, keyof Paging> = {
        filter: async (resourceName, rows, request) => {
            await ready();
            readRequest(resourceName, request, 'filter');
            const { results } = await gated(resourceName, rows, request);
            const visible = results.filter((row): row is Row => row !== null);
            return freeze({
                visible: freeze(visible),
                deniedCount: results.length - visible.length,
            });
        },
        require: async (resourceName, rows, request) => {
            await ready();
            const resource = readRequest(resourceName, request, 'require');
            const { results, units, required, views } = await gated(resourceName, rows, request);
            const denied = units.filter(
                (unit, index) => index % views < required && unit.decided!.decision !== 'allow'
            );
            if (denied.length > 0) {
                throw new LamassuDeniedError(denied.map(unit => verdictOf(resource, unit)));
            }
            return freeze(results as Row[]);
        },
        read: async (resourceName, key, request) => {
            await ready();
            const resource = readRequest(resourceName, request, 'read');
            viewRequest(resource, request);
            const prepared = checkKey(resource, key, 'read');
            const loaded = await loadRows(resource, new Map([[prepared.keyId, prepared.key]]));
            const row = loaded.get(prepared.keyId) as Row | null;
            if (row === null) {
                return freeze({ found: false as const });
            }
            const { results } = await gated(resourceName, [row], request, loaderFail(resource));
            const [value] = results as readonly [Row | null];
            return value === null
                ? freeze({ found: false as const })
                : freeze({ found: true as const, value });
        },
        scope: async (resourceName, request) => {
            await ready();
            // Only required views: an optional view has no filter
            const resource = readRequest(resourceName, request, 'scope', ['views']);
            const { required } = viewRequest(resource, request);
            const views = required.map(view => view.name);
            // Viewer facts load through the gate's memo, so the scope and the gate read one value. They don't depend
            // on each other, so up to loadConcurrency are in flight at once (SPEC.md section 12)
            await settleInOrder(
                scopeViewerFacts(policy, resource.name, views, play, scope).filter(
                    name => typeof factSource(sources, name) === 'function'
                ),
                loadConcurrency,
                async name => loadViewerFact({ name, type: policy.viewerFacts.get(name)! })
            );
            return freeze(
                createScopeDeriver({
                    policy,
                    play,
                    scope,
                    subject,
                    now,
                    viewerFact: name => viewerMemo.get(name),
                    hasViewerFact: name => typeof factSource(sources, name) === 'function',
                    hasRowFact: (owner, fact) =>
                        typeof rowFactSource(sources, owner, fact) === 'function',
                    hasLoad: owner => typeof resourceSource(sources, owner, 'load') === 'function',
                }).scope(resource.name, views)
            );
        },
        explain: async (resourceName, rows, request) => {
            await ready();
            const resource = readRequest(resourceName, request, 'explain');
            const { required, optional } = viewRequest(resource, request);
            const { units } = await decide(resource, rows, [...required, ...optional], 'explain');
            return freeze(units.map(unit => verdictOf(resource, unit)));
        },
        fromCopies: async (resourceName, copies, request) => {
            await ready();
            const resource = readRequest(resourceName, request, 'fromCopies');
            const { required, optional } = viewRequest(resource, request);
            const views = [...required, ...optional];
            const { prepared, units } = await decide(resource, copies, views, 'copy');
            const allowed: Row[] = [];
            const denied: Key[] = [];
            const recheck: Key[] = [];
            for (const [index, row] of prepared.entries()) {
                const mine = units.slice(index * views.length, (index + 1) * views.length);
                if (
                    mine.slice(0, required.length).some(unit => unit.decided!.decision === 'deny')
                ) {
                    denied.push(row.key);
                } else if (mine.every(unit => unit.decided!.decision !== 'recheck')) {
                    // No required view is denied or recheck, so every one is allowed
                    allowed.push(output(row, mine, required.length)!);
                } else {
                    // A required view, or an optional one, can't be decided from the copy
                    recheck.push(row.key);
                }
            }
            return freeze({
                allowed: freeze(allowed),
                denied: freeze(denied),
                recheck: freeze(recheck),
            });
        },
        unsafeBypass: async (resourceName, rows, bypass) => {
            await ready();
            const resource = resourceOf(policy, resourceName);
            const reason = unsafeReason('unsafeBypass', bypass);
            // One copy, taken before anything is awaited: the rows audited are the rows returned
            const copied = [...rowList(rows)] as Row[];
            const keys = copied.map(row => prepare(resource, row, new Set(resource.key)).key);
            // The rows are returned only once the sink has accepted the entry
            await audit({
                kind: 'bypass',
                resource: resource.name,
                keys: freeze(keys),
                reason,
                principal,
                now,
            });
            return freeze(copied);
        },
        fromKeys: async (resourceName, keys, request) => {
            await ready();
            const resource = readRequest(resourceName, request, 'fromKeys', [
                'mode',
                'optional',
                'views',
            ]);
            const { required } = viewRequest(resource, request);
            // Whether a denied row throws is always the caller's explicit choice
            const mode = own(request, 'mode');
            if (mode !== 'filter' && mode !== 'require') {
                throw new LamassuUsageError("fromKeys needs mode: 'filter' or 'require'");
            }
            const {
                keys: checked,
                found,
                gated: { results, units, views },
            } = await gatedByKeys(
                resource,
                rowList(keys),
                request,
                (column, message) => new LamassuUsageError(`key ${column} ${message}`)
            );
            if (mode === 'filter') {
                const visible = results.filter((row): row is Row => row !== null);
                return freeze({
                    visible: freeze(visible),
                    deniedCount: checked.length - visible.length,
                });
            }
            const denied: Verdict[] = [];
            let index = 0;
            for (const [at, row] of found.entries()) {
                if (row === null) {
                    denied.push(
                        ...required.map(view => notFoundVerdict(resource, checked[at]!, view))
                    );
                } else {
                    const ofRow = units.slice(index * views, index * views + required.length);
                    denied.push(
                        ...ofRow
                            .filter(unit => unit.decided!.decision !== 'allow')
                            .map(unit => verdictOf(resource, unit))
                    );
                    index += 1;
                }
            }
            if (denied.length > 0) {
                throw new LamassuDeniedError(denied);
            }
            return freeze(results as Row[]);
        },
        ...writes,
        unsafeRawWrite: async (resourceName, rawWrite, write) => {
            const resource = resourceOf(policy, resourceName);
            const reason = unsafeReason('unsafeRawWrite', rawWrite);
            // Checked before the gate is spent and the write audited, as apply checks its applier
            const callWrite = functionArgument(
                write,
                'unsafeRawWrite needs a write: a function that writes and returns what it returns'
            );
            await spend();
            // `write` is called only once the sink has accepted the entry
            await audit({
                kind: 'raw-write',
                resource: resource.name,
                reason,
                principal,
                now,
            });
            return callWrite();
        },
        unsafeUncheckedAggregate: async (resourceName, aggregate, runAggregate) => {
            await ready();
            const resource = resourceOf(policy, resourceName);
            const reason = unsafeReason('unsafeUncheckedAggregate', aggregate);
            const callAggregate = functionArgument(
                runAggregate,
                'unsafeUncheckedAggregate needs run: a function that computes the aggregate'
            );
            // `run` is called only once the sink has accepted the entry
            await audit({
                kind: 'unchecked-aggregate',
                resource: resource.name,
                reason,
                principal,
                now,
            });
            return callAggregate();
        },
    };
    return {
        ...gate,
        ...createPaging({
            scope: gate.scope,
            columnsOf: async (resourceName, request, call, fields) => {
                await ready();
                const resource = readRequest(resourceName, request, call, fields);
                const { required } = viewRequest(resource, request);
                const orderable = new Set([
                    ...resource.key,
                    ...required.flatMap(view => view.columns),
                ]);
                return {
                    key: resource.key,
                    orderable: new Map(
                        orderable.values().map(column => [column, resource.columns.get(column)!])
                    ),
                };
            },
            checkPosition: (resourceName, position, columns, label) => {
                const { values } = prepare(
                    resourceOf(policy, resourceName),
                    position,
                    new Set(columns),
                    (column, message) => new LamassuUsageError(`${label}.${column} ${message}`)
                );
                return freeze(Object.fromEntries(columns.map(column => [column, values[column]])));
            },
            staticWidening: (resourceName, views) => {
                const widened = new Map<string, Widened>();
                for (const view of views) {
                    for (const leaf of staticViewWidening(
                        policy,
                        `${resourceName}.${view}`,
                        play
                    )) {
                        widened.set(leaf.path, leaf);
                    }
                }
                return widened.values().toArray();
            },
            decide: async (resourceName, rows, request, isAdmitted) => {
                const { results } = await gated(
                    resourceName,
                    rows as readonly Row[],
                    request,
                    undefined,
                    isAdmitted
                );
                return results;
            },
            decideKeys: async (resourceName, keys, request, columns, isAdmitted) => {
                const resource = resourceOf(policy, resourceName);
                const { found, gated: decided } = await gatedByKeys(
                    resource,
                    keys,
                    request,
                    (column, message) =>
                        new LamassuLoaderError(
                            `${resource.name} fetch`,
                            `key ${column} ${message}`
                        ),
                    columns,
                    isAdmitted
                );
                let index = 0;
                return found.map(row => {
                    if (row === null) {
                        return null;
                    }
                    index += 1;
                    return decided.results[index - 1]!;
                });
            },
        }),
    };
};
