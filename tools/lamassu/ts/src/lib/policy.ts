import type { CodeImplementations, CompiledPolicy } from '#internal/lib/analyze.js';
import type { PolicyTypes } from '#internal/lib/builder.js';
import type { PolicyDescription } from '#internal/lib/describe.js';
import type { PolicyDocument } from '#internal/lib/document.js';
import type { LoaderContext, RuntimeGate } from '#internal/lib/gate.js';
import type { LoadLogEntry, MemoryWorld } from '#internal/lib/memory.js';
import type {
    CandidateAnswer,
    CandidateRequest,
    CursorMode,
    PageOrder,
} from '#internal/lib/paging.js';
import type { AuditEntry, Principal } from '#internal/lib/principal.js';
import type { Scope } from '#internal/lib/scope.js';
import type { RuntimeValue } from '#internal/lib/types.js';
import type { Unchecked } from '#internal/lib/unchecked.js';
import type { Key, Verdict } from '#internal/lib/verdict.js';
import type {
    Applied,
    Applier,
    Approval,
    Authorized,
    AuthorizedMany,
} from '#internal/lib/write.js';
import { analyze } from '#internal/lib/analyze.js';
import { describeCompiled } from '#internal/lib/describe.js';
import { checkShape } from '#internal/lib/document.js';
import { LamassuUsageError } from '#internal/lib/errors.js';
import { createRuntimeGate } from '#internal/lib/gate.js';
import { answersByKey, columnsIdOf } from '#internal/lib/keys.js';
import { createMemorySources } from '#internal/lib/memory.js';
import { scopeIds } from '#internal/lib/principal.js';
import { checkValue } from '#internal/lib/types.js';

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
const compiledPolicies = new WeakMap<object, CompiledPolicy>();

const isObject = (value: unknown): value is Readonly<Record<string, unknown>> =>
    typeof value === 'object' && value !== null;

const compiledOf = (policy: unknown): CompiledPolicy => {
    const compiled = isObject(policy) ? compiledPolicies.get(policy) : undefined;
    if (compiled === undefined) {
        // A policy holds its document, which names its SPEC version. One with no compiled form here is most likely
        // another copy of lamassu's (two versions installed, or one bundled twice), whose brand this copy can't read
        if (
            isObject(policy) &&
            isObject(policy.document) &&
            typeof policy.document.lamassu === 'string'
        ) {
            throw new LamassuUsageError(
                'Expected a policy from buildPolicy or definePolicy, and this one looks like it comes from another ' +
                    'copy of lamassu: two copies are loaded. Rebuild it for this copy with ' +
                    'definePolicy(policy.document, { code }), or load a single copy'
            );
        }
        throw new LamassuUsageError('Expected a policy from buildPolicy or definePolicy');
    }
    return compiled;
};

/**
 * The id the gate tells some columns of a resource's rows apart by (a `bigint` as its number), for the test kit.
 *
 * @param policy - from `buildPolicy` or `definePolicy`
 * @param resource - a resource of the policy
 * @param columns - columns of the resource, such as its key
 * @param row - the row, or a key holding those columns
 * @returns their id, or `undefined` when a column holds neither null nor a value of its type
 */
export const columnsIdOfPolicy = (
    policy: Policy<PolicyTypes>,
    resource: string,
    columns: readonly string[],
    row: Readonly<Record<string, unknown>>
): string | undefined => columnsIdOf(compiledOf(policy).resources.get(resource)!, columns, row);

/**
 * Reads one value of a row fact as rules do, for the test kit: a record as its declared fields, a time as its
 * milliseconds.
 *
 * @param policy - from `buildPolicy` or `definePolicy`
 * @param resource - a resource of the policy
 * @param fact - a row fact of the resource
 * @param value - the value, in any encoding a loader may give
 * @param fail - makes the error for a value that isn't of the fact's type
 * @returns what a rule reads of it
 * @throws {Error} the error `fail` makes
 */
export const rowFactValue = (
    policy: Policy<PolicyTypes>,
    resource: string,
    fact: string,
    value: unknown,
    fail: (message: string) => Error
): RuntimeValue =>
    checkValue(
        compiledOf(policy).resources.get(resource)!.rowFacts.get(fact)!.type,
        value,
        message => {
            throw fail(message);
        }
    ).value;

/**
 * Pairs a row fact loader's answers with the keys it was asked for as the gate does, for the test kit.
 *
 * @param policy - from `buildPolicy` or `definePolicy`
 * @param resource - a resource of the policy
 * @param fact - a row fact of the resource
 * @param keys - the keys the loader was asked for, each once
 * @param answers - what it returned
 * @param fail - makes the error for an answer that breaks the loader's contract
 * @returns the answer to each key, in the order of the keys
 * @throws {Error} the error `fail` makes
 */
export const rowFactAnswers = (
    policy: Policy<PolicyTypes>,
    resource: string,
    fact: string,
    keys: readonly Key[],
    answers: unknown,
    fail: (message: string) => Error
): readonly unknown[] => {
    const compiled = compiledOf(policy).resources.get(resource)!;
    const { key: columns } = compiled.rowFacts.get(fact)!;
    const asked = new Map(keys.map(key => [columnsIdOf(compiled, columns, key)!, key]));
    const byKey = answersByKey(compiled, columns, asked, answers, fail);
    return asked
        .keys()
        .map(id => byKey.get(id))
        .toArray();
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
                readonly input: Readonly<Record<string, unknown>>;
                readonly key: string;
                readonly facts: Readonly<
                    Record<string, { readonly key: string; readonly value: unknown }>
                >;
                readonly views: Readonly<Record<string, string>>;
                readonly requiredFacts: never;
                readonly requiredLoaders: never;
                readonly writes: {
                    readonly ops: Readonly<Record<string, string>>;
                    readonly upsert: true;
                };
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
 * Closes a scope over delegation: the views and write ops listed, then every view their rules (deny, allow and boundary)
 * reach through `visible`, directly or through others, each once, in the order first reached. A write op reaches its
 * target, its after view and the views its rules delegate to. A delegated or service principal sees a
 * view only if every view it delegates to is in its scope too, since a delegation outside the scope is unknown (which
 * can only hide rows): pass the closed list as its `scope` to let the listed views work in full. The scope is never
 * closed implicitly, so it always says exactly which views a principal reaches.
 *
 * @template T - the policy's types
 * @param policy - the policy whose delegations are followed
 * @param views - view and write op ids, `resource.view` or `resource.op`
 * @returns the ids listed and the views they reach, frozen
 * @throws {LamassuUsageError} for an id that isn't a view or write op of the policy
 */
export const closeScope = <T extends PolicyTypes>(
    policy: Policy<T>,
    views: readonly ScopeIdOf<T>[]
): readonly ScopeIdOf<T>[] => {
    const compiled = compiledOf(policy);
    const targets = new Map<string, readonly string[]>(
        Map.groupBy(compiled.delegations, edge => edge.from)
            .entries()
            .map(([from, edges]) => [from, edges.map(edge => edge.to)])
    );
    for (const resource of compiled.resources.values()) {
        if (resource.writes === null) {
            continue;
        }
        for (const op of resource.writes.ops.values()) {
            targets.set(op.id, op.views);
        }
    }
    const known = scopeIds(compiled);
    const closed: string[] = [];
    const reach = (id: string): void => {
        if (!closed.includes(id)) {
            closed.push(id);
        }
    };
    for (const id of views as readonly unknown[]) {
        if (typeof id !== 'string' || !known.has(id)) {
            throw new LamassuUsageError(
                `${JSON.stringify(id)} isn't a view or write op of the policy`
            );
        }
        reach(id);
    }
    // `closed` grows as it is walked, so each view reached is walked in turn
    for (const id of closed) {
        const reached = targets.get(id);
        if (reached === undefined) {
            continue;
        }
        for (const to of reached) {
            reach(to);
        }
    }
    return Object.freeze(closed) as readonly ScopeIdOf<T>[];
};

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
type InputOf<T extends PolicyTypes, R extends ResourceName<T>> = Resources<T>[R]['input'];

/**
 * A key as a call takes it: its columns as a row hands them in (a `bigint` or a `Date` too).
 *
 * @template T - the policy's types
 * @template R - the name of a resource in the policy
 */
type KeyInput<T extends PolicyTypes, R extends ResourceName<T>> = Pick<
    InputOf<T, R>,
    Resources<T>[R]['key']
>;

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
 * The resources whose rows are written.
 *
 * @template T - the policy's types
 */
type WritableName<T extends PolicyTypes> = {
    [R in ResourceName<T>]: Resources<T>[R]['writes'] extends null ? never : R;
}[ResourceName<T>];
type WritesTypesOf<T extends PolicyTypes, R extends ResourceName<T>> = NonNullable<
    Resources<T>[R]['writes']
>;
type UpdateOpOf<T extends PolicyTypes, R extends ResourceName<T>> = string &
    keyof WritesTypesOf<T, R>['ops'];

/**
 * What a scope lists: a view, or a write op (`resource.create`, `resource.delete`, `resource.<update>`).
 *
 * @template T - the policy's types
 */
type ScopeIdOf<T extends PolicyTypes> =
    | ViewIdOf<T>
    | {
          [R in WritableName<T>]: `${R}.${'create' | 'delete' | UpdateOpOf<T, R>}`;
      }[WritableName<T>];

/**
 * A value as a write takes it: typed, or unchecked (input from a client, say), which the gate checks either way.
 *
 * @template V - the value's type
 */
type Given<V> = Unchecked<V> | V;

/**
 * The columns an update op may change, each optional.
 *
 * @template T - the policy's types
 * @template R - the resource written
 * @template O - the update op
 */
type PatchOf<
    T extends PolicyTypes,
    R extends ResourceName<T>,
    O extends UpdateOpOf<T, R>,
> = Partial<Pick<InputOf<T, R>, WritesTypesOf<T, R>['ops'][O]>>;

/**
 * The views a write returns of the row it leaves: every one of `views` must be allowed, possibly none (then nothing is
 * returned), and each `optional` one is reported as granted or not.
 *
 * @template Req - the names of the required views
 * @template Opt - the names of the optional views
 */
export interface WriteViews<Req extends string, Opt extends string> {
    readonly views: readonly Req[];
    readonly optional?: readonly Opt[];
}

/**
 * A request to `authorize`: a create, a delete, an update op with its patch, or an upsert.
 *
 * @template T - the policy's types
 * @template R - the resource written
 * @template Req - the views returned
 * @template Opt - the optional views returned
 */
export type WriteRequest<
    T extends PolicyTypes,
    R extends ResourceName<T>,
    Req extends ViewName<T, R>,
    Opt extends ViewName<T, R>,
> =
    | {
          [O in UpdateOpOf<T, R>]: WriteViews<Req, Opt> & {
              readonly op: O;
              readonly key: KeyInput<T, R>;
              readonly patch: Given<PatchOf<T, R, O>>;
          };
      }[UpdateOpOf<T, R>]
    | { readonly op: 'delete'; readonly key: KeyInput<T, R> }
    | (WritesTypesOf<T, R>['upsert'] extends true
          ? WriteViews<Req, Opt> & {
                readonly op: 'upsert';
                readonly row: Given<InputOf<T, R>>;
                readonly onConflict: {
                    [O in UpdateOpOf<T, R>]: {
                        readonly op: O;
                        readonly patch: Given<PatchOf<T, R, O>>;
                    };
                }[UpdateOpOf<T, R>];
            }
          : never)
    | (WriteViews<Req, Opt> & { readonly op: 'create'; readonly row: Given<InputOf<T, R>> });

/**
 * How `authorizeMany` treats a denied row: `'all-or-nothing'` approves every row or none, `'permitted-only'` approves
 * those allowed. There is no default.
 */
export type WriteManyMode = 'all-or-nothing' | 'permitted-only';

/**
 * A request to `authorizeMany`: new rows, or keys to delete, or keys to update with one patch, and the mode.
 *
 * @template T - the policy's types
 * @template R - the resource written
 * @template Req - the views returned
 * @template Opt - the optional views returned
 */
export type WriteManyRequest<
    T extends PolicyTypes,
    R extends ResourceName<T>,
    Req extends ViewName<T, R>,
    Opt extends ViewName<T, R>,
> = { readonly mode: WriteManyMode } & (
    | {
          [O in UpdateOpOf<T, R>]: WriteViews<Req, Opt> & {
              readonly op: O;
              readonly keys: readonly KeyInput<T, R>[];
              readonly patch: Given<PatchOf<T, R, O>>;
          };
      }[UpdateOpOf<T, R>]
    | { readonly op: 'delete'; readonly keys: readonly KeyInput<T, R>[] }
    | (WriteViews<Req, Opt> & {
          readonly op: 'create';
          readonly rows: readonly Given<InputOf<T, R>>[];
      })
);

/**
 * What `apply` returns for a row written: the views asked for, or `null` when none were.
 *
 * @template T - the policy's types
 * @template R - the resource written
 * @template Req - the views returned
 * @template Opt - the optional views returned
 */
type WrittenRow<
    T extends PolicyTypes,
    R extends ResourceName<T>,
    Req extends ViewName<T, R>,
    Opt extends ViewName<T, R>,
> = [Req] extends [never] ? null : Viewed<T, R, Req, Opt>;

/**
 * The rows' own type, or every encoding the gate takes when a call was handed no rows to infer it from.
 *
 * @template T - the policy's types
 * @template R - the name of the resource
 * @template Row - the row type inferred from the call
 */
type RowOrInput<T extends PolicyTypes, R extends ResourceName<T>, Row> = [Row] extends [never]
    ? InputOf<T, R>
    : Row;

/**
 * How `fromKeys` treats a denied row: drops it (`'filter'`) or throws (`'require'`). There is no default.
 */
export type FromKeysMode = 'filter' | 'require';

/**
 * A row as a gate returns it: the key and the columns of every required view, and each optional view as granted (with
 * its columns) or not.
 *
 * @template T - the policy's types
 * @template R - the name of the resource
 * @template Req - the required views
 * @template Opt - the optional views
 * @template Row - the rows' own type: the row type the call was handed, or for rows a loader or fetcher returned, any
 * encoding of the columns the gate takes
 */
export type Viewed<
    T extends PolicyTypes,
    R extends ResourceName<T>,
    Req extends ViewName<T, R>,
    Opt extends ViewName<T, R>,
    Row extends InputOf<T, R> = InputOf<T, R>,
> = Pick<RowOrInput<T, R, Row>, Resources<T>[R]['key'] | Resources<T>[R]['views'][Req]> & {
    readonly views: {
        readonly [O in Opt]:
            | { readonly granted: false }
            | {
                  readonly granted: true;
                  readonly value: Pick<
                      RowOrInput<T, R, Row>,
                      Resources<T>[R]['key'] | Resources<T>[R]['views'][O]
                  >;
              };
    };
};

type Loader<S extends number | string, Value> = (
    context: LoaderContext<S>
) => Promise<Value> | Value;
type BatchLoader<S extends number | string, K, Value> = (
    keys: readonly K[],
    context: LoaderContext<S>
) => Promise<readonly Value[]> | readonly Value[];

/**
 * A row as a call takes it: as the app has it, or unchecked, as a loader or fetcher returned it.
 *
 * @template T - the policy's types
 * @template R - the name of the resource
 */
type RowInput<T extends PolicyTypes, R extends ResourceName<T>> =
    | InputOf<T, R>
    | Unchecked<InputOf<T, R>>;

/**
 * A viewer fact's loader.
 *
 * @template T - the policy's types
 * @template F - the name of the fact
 */
export type ViewerFactLoader<
    T extends PolicyTypes,
    F extends string & keyof T['viewerFacts'],
> = Loader<T['subject'], T['viewerFacts'][F]>;

/**
 * What a row fact's loader answers one key with.
 *
 * @template K - the key: the fact's key columns, and whatever else the object holds, which isn't read
 * @template V - the fact's value
 */
export interface RowFactAnswer<K, V> {
    readonly key: K;
    readonly value: V;
}

/**
 * A row fact's loader: one `{ key, value }` per key it is given, in any order. An answer names the key it is for, so
 * the rows of a query can be answered as they come; a key with no row still needs its answer, such as `null`.
 *
 * @template T - the policy's types
 * @template R - the name of the resource
 * @template F - the name of the fact
 */
export type RowFactLoader<
    T extends PolicyTypes,
    R extends ResourceName<T>,
    F extends string & keyof Resources<T>[R]['facts'],
> = BatchLoader<
    T['subject'],
    Pick<RowOf<T, R>, Resources<T>[R]['facts'][F]['key']>,
    RowFactAnswer<
        Pick<InputOf<T, R>, Resources<T>[R]['facts'][F]['key']>,
        Resources<T>[R]['facts'][F]['value']
    >
>;

/**
 * A resource's loader: one row (or `null`, for none) per key, in order.
 *
 * @template T - the policy's types
 * @template R - the name of the resource
 */
export type ResourceLoader<T extends PolicyTypes, R extends ResourceName<T>> = BatchLoader<
    T['subject'],
    KeyOf<T, R>,
    RowInput<T, R> | null
>;

type KeyColumn<T extends PolicyTypes, R extends ResourceName<T>> = Resources<T>[R]['key'];

/**
 * A column a page of `R` through the required views `Req` may be ordered by: a key column or a column of one of them,
 * never a set. A column the caller can't read would show its values through the order of the rows it can.
 *
 * @template T - the policy's types
 * @template R - the name of the resource
 * @template Req - the required views
 */
type OrderableColumn<
    T extends PolicyTypes,
    R extends ResourceName<T>,
    Req extends ViewName<T, R>,
> = {
    [C in KeyColumn<T, R> | Resources<T>[R]['views'][Req]]: NonNullable<
        RowOf<T, R>[C]
    > extends readonly unknown[]
        ? never
        : C;
}[KeyColumn<T, R> | Resources<T>[R]['views'][Req]];

/**
 * One column of a page's `order`: `nulls` is required for a nullable column, and refused for one that is never null.
 *
 * @template T - the policy's types
 * @template R - the name of the resource
 * @template Req - the required views
 */
export type OrderOf<
    T extends PolicyTypes,
    R extends ResourceName<T>,
    Req extends ViewName<T, R>,
> = {
    [C in OrderableColumn<T, R, Req>]: unknown extends RowOf<T, R>[C]
        ? PageOrder<C>
        : null extends RowOf<T, R>[C]
          ? PageOrder<C> & { readonly nulls: 'first' | 'last' }
          : Omit<PageOrder<C>, 'nulls'> & { readonly nulls?: never };
}[OrderableColumn<T, R, Req>];

type ColumnOf<E> = E extends { readonly column: infer C } ? C : never;

type OrderColumns<T extends PolicyTypes, R extends ResourceName<T>, O> =
    | KeyColumn<T, R>
    | (ColumnOf<O extends readonly unknown[] ? O[number] : never> & keyof RowOf<T, R>);

/**
 * A position in a walk: the key, and in an ordered page the order columns' values, as rules read them.
 *
 * @template T - the policy's types
 * @template R - the name of the resource
 * @template O - the page's order, `readonly []` for none
 */
export type PositionOf<T extends PolicyTypes, R extends ResourceName<T>, O = readonly []> = Pick<
    RowOf<T, R>,
    OrderColumns<T, R, O>
>;

/**
 * A position as a fetcher hands it back in `{ keys }`: its columns as a row holds them (a `bigint` or a `Date` too).
 *
 * @template T - the policy's types
 * @template R - the name of the resource
 * @template O - the page's order
 */
type PositionInput<T extends PolicyTypes, R extends ResourceName<T>, O> = Pick<
    InputOf<T, R>,
    OrderColumns<T, R, O> & keyof InputOf<T, R>
>;

/**
 * Fetches candidate rows for `page` and `countVisible` (SPEC.md section 7.7): at most `limit` rows strictly after the
 * position `after`, in the request's `order` then by key (in an order of its own when there is none), or `{ keys }` of
 * as many positions for the gate to load by key through the resource's `load`. It may use the scope to select fewer;
 * the gate decides each row either way.
 *
 * @template T - the policy's types
 * @template R - the name of the resource
 * @template In - the rows' own type, which `page` returns them as
 * @template O - the page's order, `readonly []` for none
 */
export type CandidateFetcher<
    T extends PolicyTypes,
    R extends ResourceName<T>,
    In extends InputOf<T, R> = InputOf<T, R>,
    O = readonly [],
> = (
    request: CandidateRequest<PositionOf<T, R, O>>
) =>
    | CandidateAnswer<
          In | Unchecked<In>,
          PositionInput<T, R, O> | Unchecked<PositionInput<T, R, O>>
      >
    | Promise<
          CandidateAnswer<
              In | Unchecked<In>,
              PositionInput<T, R, O> | Unchecked<PositionInput<T, R, O>>
          >
      >;

/**
 * How `page` and `countVisible` fetch: the fetcher, how cursors cross to the caller, the cursor to start after (`null`
 * from the start), how many candidates to ask for at a time, and how many times at most.
 *
 * @template T - the policy's types
 * @template R - the name of the resource
 * @template In - the rows' own type, as the fetcher returns them
 * @template C - how cursors cross: the app's seal, or `'unsafePlain'` for plain positions
 * @template O - the page's order, `readonly []` for none
 */
export interface Fetching<
    T extends PolicyTypes,
    R extends ResourceName<T>,
    In extends InputOf<T, R> = InputOf<T, R>,
    C extends CursorMode<PositionOf<T, R, O>> = CursorMode<KeyOf<T, R>>,
    O = readonly [],
> {
    readonly fetch: CandidateFetcher<T, R, In, O>;
    readonly cursor: C;
    readonly after?: CursorOf<T, R, C, O> | null;
    readonly batchSize?: number;
    readonly maxFetches: number;
}

/**
 * A cursor as a walk returns it and takes it back: a string the app's seal made, or a plain position.
 *
 * @template T - the policy's types
 * @template R - the name of the resource
 * @template C - how cursors cross
 * @template O - the page's order, `readonly []` for none
 */
export type CursorOf<
    T extends PolicyTypes,
    R extends ResourceName<T>,
    C extends CursorMode<PositionOf<T, R, O>>,
    O = readonly [],
> = C extends 'unsafePlain' ? PositionOf<T, R, O> : string;

type RowFactLoaders<T extends PolicyTypes, R extends ResourceName<T>> = {
    readonly [N in Exclude<
        keyof Resources<T>[R]['facts'],
        Resources<T>[R]['requiredFacts']
    >]?: RowFactLoader<T, R, string & N>;
} & {
    readonly [N in Resources<T>[R]['requiredFacts'] &
        keyof Resources<T>[R]['facts']]: RowFactLoader<T, R, string & N>;
};

type ResourceSources<T extends PolicyTypes, R extends ResourceName<T>> = ([
    Resources<T>[R]['requiredFacts'],
] extends [never]
    ? { readonly facts?: RowFactLoaders<T, R> }
    : { readonly facts: RowFactLoaders<T, R> }) &
    ([Resources<T>[R]['requiredLoaders']] extends [never]
        ? { readonly load?: ResourceLoader<T, R> }
        : { readonly load: ResourceLoader<T, R> });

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
            T['subject'],
            T['viewerFacts'][N]
        >;
    } & {
        readonly [N in T['requiredViewerFacts'] & keyof T['viewerFacts']]: Loader<
            T['subject'],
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
    readonly principal: Principal<T['subject'], ScopeIdOf<T>>;
    /**
     * Milliseconds since the epoch, fixed for the gate: rules never read a clock.
     */
    readonly now: number;
    readonly sources: Sources<T>;
    /**
     * Receives every `unsafeBypass`, `unsafeUncheckedAggregate` and `unsafeRawWrite`, every unbounded service, and every
     * call that ran a code rule. It may be async: each call awaits it, so a sink that rejects (or throws) fails the call,
     * and a bypass returns its rows (an unsafe write or aggregate runs) only once the entry is accepted. For an unbounded service, a sink that throws fails `createGate`, and one that rejects fails
     * every call.
     */
    readonly audit: (entry: AuditEntry<T['subject']>) => Promise<void> | void;
    /**
     * How many loads one call may have in flight at once, where its loads don't depend on each other: the viewer facts
     * a `scope` reads, and so those of `page` and the counts. A positive safe integer, 1 when omitted: loaders bound to
     * one connection can't run together (a transaction runs one query at a time), and a write's gate is made inside its
     * transaction. Loaders backed by a pool may raise it, to at most what the pool holds, since each load in flight
     * takes a connection of its own.
     */
    readonly loadConcurrency?: number;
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
 * Checks every row before the app sees it (SPEC.md, "The gate"). One per request: it memoizes facts and rows for one
 * principal at one `now`, and decides a row afresh each time it is handed one (SPEC.md section 7.5).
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
        In extends InputOf<T, R> = InputOf<T, R>,
    >(
        resource: R,
        rows: readonly (In | Unchecked<In>)[],
        views: Views<Req, Opt>
    ) => Promise<{
        readonly visible: readonly Viewed<T, R, Req, Opt, In>[];
        readonly deniedCount: number;
    }>;
    /**
     * Returns every row, or throws `LamassuDeniedError` when the principal may not see one.
     */
    require: <
        R extends ResourceName<T>,
        const Req extends ViewName<T, R>,
        const Opt extends ViewName<T, R> = never,
        In extends InputOf<T, R> = InputOf<T, R>,
    >(
        resource: R,
        rows: readonly (In | Unchecked<In>)[],
        views: Views<Req, Opt>
    ) => Promise<readonly Viewed<T, R, Req, Opt, In>[]>;
    /**
     * Loads one row by key and checks it. A row the principal may not see is reported as not found.
     */
    read: <
        R extends ResourceName<T>,
        const Req extends ViewName<T, R>,
        const Opt extends ViewName<T, R> = never,
    >(
        resource: R,
        key: KeyInput<T, R>,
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
        rows: readonly RowInput<T, R>[],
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
        In extends InputOf<T, R> = InputOf<T, R>,
    >(
        resource: R,
        copies: readonly (In | Unchecked<In>)[],
        views: Views<Req, Opt>
    ) => Promise<{
        readonly allowed: readonly Viewed<T, R, Req, Opt, In>[];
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
     * Loads rows by key and gates them, for rows a query returned without the gate's say over what it selected (raw
     * SQL, an ORM): only their keys are read, since any other column may come from another row. `mode` is required:
     * `'filter'` returns the rows the principal may see, as `filter` does, counting a key with no row as denied;
     * `'require'` returns every row, as `require` does, or throws `LamassuDeniedError` with the verdict of each denied
     * row and view, a key with no row decided by `not-found`.
     */
    fromKeys: <
        R extends ResourceName<T>,
        const Req extends ViewName<T, R>,
        const Opt extends ViewName<T, R> = never,
        const M extends FromKeysMode = FromKeysMode,
    >(
        resource: R,
        keys: readonly (KeyInput<T, R> | Unchecked<KeyInput<T, R>>)[],
        options: Views<Req, Opt> & { readonly mode: M }
    ) => Promise<
        M extends 'require'
            ? readonly Viewed<T, R, Req, Opt>[]
            : {
                  readonly visible: readonly Viewed<T, R, Req, Opt>[];
                  readonly deniedCount: number;
              }
    >;
    /**
     * Returns a page of at most `limit` visible rows, from candidates the fetcher returns `batchSize` at a time (by
     * default `limit`), fetching at most `maxFetches` times. A page can be short, even empty, and still have a
     * `nextCursor`: pass it as `after` for the next page. `nextCursor` is `null` at the end. Cursors are sealed with the
     * app's `cursor: { seal, open }`, or plain positions with `cursor: 'unsafePlain'`.
     *
     * `order` lists columns (key columns, or columns of the required views) the fetcher orders by, then by key
     * ascending; a position is then the key and those columns' values. Without it, the order is the fetcher's own.
     */
    page: <
        R extends ResourceName<T>,
        const Req extends ViewName<T, R>,
        const Opt extends ViewName<T, R> = never,
        In extends InputOf<T, R> = InputOf<T, R>,
        const O extends readonly OrderOf<T, R, Req>[] = readonly [],
        const C extends CursorMode<PositionOf<T, R, O>> = CursorMode<PositionOf<T, R, O>>,
    >(
        resource: R,
        options: Fetching<T, R, In, C, O> &
            Views<Req, Opt> & { readonly limit: number; readonly order?: O }
    ) => Promise<{
        readonly visible: readonly Viewed<T, R, Req, Opt, In>[];
        readonly nextCursor: CursorOf<T, R, C, O> | null;
    }>;
    /**
     * Counts the visible rows among the candidates of at most `maxFetches` fetches of `batchSize` rows. A
     * `nextCursor` that isn't `null` means the count stopped there: pass it as `after` to go on.
     */
    countVisible: <
        R extends ResourceName<T>,
        const Req extends ViewName<T, R>,
        const C extends CursorMode<KeyOf<T, R>> = CursorMode<KeyOf<T, R>>,
    >(
        resource: R,
        options: Fetching<T, R, InputOf<T, R>, C> & {
            readonly batchSize: number;
        } & { readonly views: readonly [Req, ...Req[]] }
    ) => Promise<{ readonly count: number; readonly nextCursor: CursorOf<T, R, C> | null }>;
    /**
     * Counts the rows of an exact scope with the app's `count` (a translator's `count` query, say), without gating
     * them. Throws `LamassuUsageError` unless the policy makes each view's scope exact for the principal's kind
     * (`describePolicy`), whatever the request's facts.
     */
    countExact: <R extends ResourceName<T>, const Req extends ViewName<T, R>>(
        resource: R,
        options: {
            readonly views: readonly [Req, ...Req[]];
            readonly count: (scope: Scope) => number | Promise<number>;
        }
    ) => Promise<number>;
    /**
     * Reports an unchecked aggregate to the audit sink, then runs it and returns its result. For a fixed query the gate
     * can't check row by row, such as a total across every principal.
     */
    unsafeUncheckedAggregate: <A>(
        resource: ResourceName<T>,
        options: { readonly reason: string },
        run: () => A | Promise<A>
    ) => Promise<A>;
    /**
     * Decides one write (SPEC.md, "Writes"): a create, an update op, a delete or an upsert. Approves it, or reports the
     * row as not found (no row, or one the principal can't target), the write as forbidden (with the verdict of each
     * check that denied it), or the request's row or patch as invalid. The approval holds the rows decided on; nothing
     * is written until `apply`.
     */
    authorize: <
        R extends WritableName<T>,
        const Req extends ViewName<T, R> = never,
        const Opt extends ViewName<T, R> = never,
    >(
        resource: R,
        request: WriteRequest<T, R, Req, Opt>
    ) => Promise<Authorized<WrittenRow<T, R, Req, Opt>, InputOf<T, R>>>;
    /**
     * Decides a write of many rows with one op. `mode` is required: `'all-or-nothing'` approves every row or none (not
     * found when any key has no row the principal can target, else forbidden), `'permitted-only'` approves the rows
     * allowed and counts the rest.
     */
    authorizeMany: <
        R extends WritableName<T>,
        const Req extends ViewName<T, R> = never,
        const Opt extends ViewName<T, R> = never,
    >(
        resource: R,
        request: WriteManyRequest<T, R, Req, Opt>
    ) => Promise<AuthorizedMany<WrittenRow<T, R, Req, Opt>, InputOf<T, R>>>;
    /**
     * Applies an approval of this gate through the app's applier, then spends the gate: any later call is refused. The
     * applier writes the rows and returns each as written; a row that isn't exactly the one approved throws
     * `LamassuApplyError`, and a `null` (a row found changed or gone) gives `conflict`.
     */
    apply: <After, Written extends Readonly<Record<string, unknown>>>(
        approval: Approval<After, Written>,
        applier: Applier<Written>
    ) => Promise<Applied<After>>;
    /**
     * Reports a write the gate doesn't decide to the audit sink, spends the gate, then runs the write. For migrations and
     * support tools.
     */
    unsafeRawWrite: <A>(
        resource: ResourceName<T>,
        options: { readonly reason: string },
        run: () => A | Promise<A>
    ) => Promise<A>;
    /**
     * Returns the rows unchecked, and reports the bypass to the audit sink. For migrations and support tools.
     */
    unsafeBypass: <R extends ResourceName<T>, In extends InputOf<T, R> = InputOf<T, R>>(
        resource: R,
        rows: readonly (In | Unchecked<In>)[],
        options: { readonly reason: string }
    ) => Promise<readonly RowOrInput<T, R, In>[]>;
}

/**
 * Creates a gate for one request.
 *
 * @template T - the policy's types
 * @param policy - from `definePolicy`
 * @param options - principal, now, sources, audit sink and load concurrency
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
