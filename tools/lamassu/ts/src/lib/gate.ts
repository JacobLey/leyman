import type {
    CompiledCode,
    CompiledPolicy,
    CompiledResource,
    CompiledRule,
    CompiledView,
    TierEntry,
} from '#internal/lib/analyze.js';
import type { Env, LoadedFact, Partial } from '#internal/lib/evaluate.js';
import type { AuditEntry, Principal } from '#internal/lib/principal.js';
import type { RuntimeValue } from '#internal/lib/types.js';
import type { Decision, Key, RuleResult, Verdict } from '#internal/lib/verdict.js';
import {
    LamassuDeniedError,
    LamassuLoaderError,
    LamassuRowError,
    LamassuUsageError,
} from '#internal/lib/errors.js';
import { evaluate } from '#internal/lib/evaluate.js';
import { checkPrincipal } from '#internal/lib/principal.js';
import { toRuntimeValue } from '#internal/lib/types.js';
import { buildVerdict } from '#internal/lib/verdict.js';

type Row = Readonly<Record<string, unknown>>;

/**
 * What loaders are told about the request.
 */
export interface LoaderContext {
    /**
     * The user whose rights or boundary apply: a user, the user a delegated principal acts for, or the subject a service
     * acts about. `null` for an unbounded service.
     */
    readonly subject: number | string | null;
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
    readonly audit: (entry: AuditEntry) => void;
}

/**
 * Which views a call asks for: rows are returned only if every `require`d view is allowed, and each `optional` view is
 * reported as granted or not.
 */
export interface ViewRequest {
    readonly require: readonly string[];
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
        views: readonly string[]
    ) => Promise<readonly Verdict[]>;
    fromCopies: (
        resource: string,
        copies: readonly Row[],
        views: readonly string[]
    ) => Promise<{
        readonly allowed: readonly Row[];
        readonly denied: readonly Key[];
        readonly recheck: readonly Key[];
    }>;
    unsafeBypass: (
        resource: string,
        rows: readonly Row[],
        options: { readonly reason: string }
    ) => readonly Row[];
}

interface Prepared {
    readonly raw: Row;
    readonly values: Readonly<Record<string, RuntimeValue>>;
    readonly key: Key;
    readonly keyId: string;
}

interface RuleState extends RuleResult {
    value: Partial;
    outcome: RuleResult['outcome'];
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
    decided: Decision | null;
    verdict: Verdict | null;
}

interface Call {
    readonly code: Map<
        string,
        { readonly resource: string; readonly rule: string; readonly keys: Map<string, Key> }
    >;
}

const idOf = (values: readonly unknown[]): string => JSON.stringify(values);

const freeze = <T extends object>(value: T): T => Object.freeze(value);

/**
 * Which rules decide a view besides its deny rules: its allow rules, the resource's near rules (a service), or none (an
 * unbounded service).
 */
type Play = 'allow' | 'near' | 'unbounded';

// Checks that don't narrow, for arguments that are typed but may not match their types at run time
const isObject = (value: unknown): boolean =>
    typeof value === 'object' && value !== null && !Array.isArray(value);
const isList = (value: unknown): boolean => Array.isArray(value);

const isRecord = (value: unknown): value is Row => isObject(value);

const playOf = (principal: Principal): Play => {
    if (principal.kind === 'service') {
        return 'near';
    }
    return principal.kind === 'unbounded-service' ? 'unbounded' : 'allow';
};

const resourceOf = (policy: CompiledPolicy, name: string): CompiledResource => {
    const resource = typeof name === 'string' ? policy.resources.get(name) : undefined;
    if (resource === undefined) {
        throw new LamassuUsageError(`The policy has no resource ${JSON.stringify(name)}`);
    }
    return resource;
};

const viewOf = (resource: CompiledResource, name: string): CompiledView => {
    const view = typeof name === 'string' ? resource.views.get(name) : undefined;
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
        return typeof sources.facts?.[entry.name] === 'function';
    }
    if (entry.kind === 'row') {
        return typeof sources.resources?.[resource.name]?.facts?.[entry.name] === 'function';
    }
    return entry.self || typeof sources.resources?.[entry.resource]?.load === 'function';
};

const pick = (row: Row, columns: Iterable<string>): Record<string, unknown> => {
    const out: Record<string, unknown> = {};
    for (const column of columns) {
        out[column] = row[column];
    }
    return out;
};

const duplicateOf = (names: readonly string[]): string | undefined =>
    names.find((name, index) => names.indexOf(name) !== index);

const viewRequest = (
    resource: CompiledResource,
    request: ViewRequest
): {
    readonly required: readonly CompiledView[];
    readonly optional: readonly CompiledView[];
} => {
    if (!isRecord(request) || !isList(request.require) || request.require.length === 0) {
        throw new LamassuUsageError(
            'views must name at least one required view ({ require: [...] }): with none, every row would be returned'
        );
    }
    const optionalNames = request.optional ?? [];
    if (!isList(optionalNames)) {
        throw new LamassuUsageError('views.optional must be an array of view names');
    }
    const duplicate = duplicateOf([...request.require, ...optionalNames]);
    if (duplicate !== undefined) {
        throw new LamassuUsageError(`View ${JSON.stringify(duplicate)} is asked for twice`);
    }
    return {
        required: request.require.map(name => viewOf(resource, name)),
        optional: optionalNames.map(name => viewOf(resource, name)),
    };
};

const viewList = (
    resource: CompiledResource,
    names: readonly string[]
): readonly CompiledView[] => {
    if (!isList(names) || names.length === 0) {
        throw new LamassuUsageError('views must name at least one view');
    }
    const duplicate = duplicateOf(names);
    if (duplicate !== undefined) {
        throw new LamassuUsageError(`View ${JSON.stringify(duplicate)} is asked for twice`);
    }
    return names.map(name => viewOf(resource, name));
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
 * Lists the sources a deny rule reads that the gate wasn't given.
 *
 * @param policy - compiled policy
 * @param sources - what the gate was given
 * @returns a description of each missing source, in policy order
 */
const missingSources = (policy: CompiledPolicy, sources: RuntimeSources): string[] => {
    const missing: string[] = [];
    for (const fact of policy.required.viewerFacts) {
        if (typeof sources.facts?.[fact] !== 'function') {
            missing.push(`facts.${fact}`);
        }
    }
    for (const [resource, facts] of policy.required.rowFacts) {
        for (const fact of facts) {
            if (typeof sources.resources?.[resource]?.facts?.[fact] !== 'function') {
                missing.push(`resources.${resource}.facts.${fact}`);
            }
        }
    }
    for (const resource of policy.required.loaders) {
        if (typeof sources.resources?.[resource]?.load !== 'function') {
            missing.push(`resources.${resource}.load`);
        }
    }
    return missing;
};

/**
 * Creates a gate: one per request, for one principal at one `now` (SPEC.md, "The gate"). Facts, loaded rows and
 * verdicts are memoized for the gate's lifetime and never shared with another gate.
 *
 * @param policy - compiled policy
 * @param options - principal, now, sources and audit sink
 * @returns the gate's untyped surface
 * @throws {LamassuUsageError} for a principal, `now`, sources or audit sink that isn't valid
 */
export const createRuntimeGate = (
    policy: CompiledPolicy,
    options: RuntimeGateOptions
): RuntimeGate => {
    /**
     * How a call evaluates: `normal` stops at the first decision, `explain` evaluates every rule, and `copy` runs only
     * copy-safe rules.
     */
    type Mode = 'copy' | 'explain' | 'normal';
    if (!isObject(options)) {
        throw new LamassuUsageError('createGate needs options: { principal, now, sources, audit }');
    }
    const { principal, now, sources, audit } = options;
    if (!Number.isSafeInteger(now)) {
        throw new LamassuUsageError('now must be a safe integer: milliseconds since the epoch');
    }
    if (typeof audit !== 'function') {
        throw new LamassuUsageError(
            'audit must be a function, which receives bypasses and unbounded services'
        );
    }
    if (!isObject(sources)) {
        throw new LamassuUsageError('sources must be an object');
    }
    const { scope, subject } = checkPrincipal(policy, principal);
    const missing = missingSources(policy, sources);
    if (missing.length > 0) {
        throw new LamassuUsageError(
            `Missing sources for facts that deny rules read: ${missing.join(', ')}. Without them the gate couldn't deny, so it refuses to start`
        );
    }
    const play = playOf(principal);
    const context: LoaderContext = { subject, now };
    if (principal.kind === 'unbounded-service') {
        audit({ kind: 'unbounded-service', reason: principal.reason, principal, now });
    }

    const viewerMemo = new Map<string, { readonly value: RuntimeValue; readonly raw: unknown }>();
    const factMemo = new Map<
        string,
        Map<string, { readonly value: RuntimeValue; readonly raw: unknown }>
    >();
    const rowMemo = new Map<string, Map<string, Row | null>>();
    const verdictMemo = new Map<string, Verdict>();
    const visibleMemo = new Map<string, boolean>();

    const isSourced = (resource: CompiledResource, entry: TierEntry): boolean =>
        isProvided(sources, resource, entry);
    const inPlay = (view: CompiledView, resource: CompiledResource): readonly CompiledRule[] => {
        if (play === 'allow') {
            return view.allow;
        }
        return play === 'near' ? resource.near : [];
    };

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
            throw new LamassuRowError(resource.name, '*', 'a row must be an object');
        }
        const values: Record<string, RuntimeValue> = {};
        for (const column of columns) {
            values[column] = toRuntimeValue(
                resource.columns.get(column)!,
                Object.hasOwn(row, column) ? row[column] : undefined,
                message => {
                    throw fail(column, message);
                }
            );
        }
        const key: Record<string, unknown> = {};
        for (const column of resource.key) {
            key[column] = row[column];
        }
        return {
            key: freeze(key),
            keyId: idOf(resource.key.map(column => row[column])),
            raw: row,
            values,
        };
    };
    /**
     * The columns deciding some views reads from a row: the key, and the columns of every rule that may run, including
     * the rules of other views of the same row they delegate to.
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
            for (const rule of [...view.deny, ...inPlay(view, resource)]) {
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
     * Names a normal-mode verdict by everything it depends on: the view, and the values of every column its rules
     * read, including the rules of views it reaches by self-delegation. Facts, rows and delegations are memoized for
     * the gate, so they can't change between calls.
     *
     * @param resource - the row's resource
     * @param view - the view decided
     * @param row - prepared row
     * @returns the view's id, and the JSON of those values
     */
    const memoColumns = new Map<CompiledView, readonly string[]>();
    const memoKey = (resource: CompiledResource, view: CompiledView, row: Prepared): string => {
        let columns = memoColumns.get(view);
        if (columns === undefined) {
            columns = columnsFor(resource, [view], 'normal').values().toArray();
            memoColumns.set(view, columns);
        }
        return `${view.id}:${idOf(columns.map(column => row.raw[column]))}`;
    };

    /**
     * Calls a viewer fact's loader, once per gate.
     *
     * @param entry - the fact's tier
     * @rejects {LamassuLoaderError} for a value of the wrong type
     */
    const loadViewerFact = async (entry: TierEntry & { kind: 'viewer' }): Promise<void> => {
        if (viewerMemo.has(entry.name)) {
            return;
        }
        const loader = sources.facts?.[entry.name] as (context: LoaderContext) => unknown;
        const raw = await loader(context);
        const value = toRuntimeValue(entry.type, raw, message => {
            throw new LamassuLoaderError(entry.name, message);
        });
        viewerMemo.set(entry.name, { value, raw });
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
            if (index >= answers.length || answers[index] === undefined) {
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
     * Calls a row fact's loader for the distinct keys of some rows that aren't memoized yet, in the order of the rows.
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
        let memo = factMemo.get(id);
        if (memo === undefined) {
            memo = new Map();
            factMemo.set(id, memo);
        }
        const wanted = new Map<string, Key>();
        for (const row of rows) {
            const keyId = idOf(entry.key.map(column => row.raw[column]));
            if (!memo.has(keyId) && !wanted.has(keyId)) {
                wanted.set(keyId, freeze(pick(row.raw, entry.key)));
            }
        }
        if (wanted.size === 0) {
            return;
        }
        const loader = sources.resources?.[resource.name]?.facts?.[entry.name] as (
            keys: readonly Key[],
            context: LoaderContext
        ) => unknown;
        const answers = await callLoader(id, loader, wanted.values().toArray());
        for (const [index, keyId] of wanted.keys().toArray().entries()) {
            const raw = answers[index];
            memo.set(keyId, {
                value: toRuntimeValue(entry.type, raw, message => {
                    throw new LamassuLoaderError(id, `key ${keyId}: ${message}`);
                }),
                raw,
            });
        }
    };

    /**
     * Loads rows by key through the resource's loader, memoized for the gate.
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
        let memo = rowMemo.get(resource.name);
        if (memo === undefined) {
            memo = new Map();
            rowMemo.set(resource.name, memo);
        }
        const wanted = [...keys].filter(([keyId]) => !memo.has(keyId));
        if (wanted.length > 0) {
            const loader = sources.resources?.[resource.name]?.load;
            if (typeof loader !== 'function') {
                throw new LamassuUsageError(
                    `No loader for ${resource.name} (sources.resources.${resource.name}.load)`
                );
            }
            const answers = await callLoader(
                resource.name,
                loader,
                wanted.map(([, key]) => key)
            );
            for (const [index, [keyId, key]] of wanted.entries()) {
                const row = answers[index];
                if (
                    row !== null &&
                    (!isRecord(row) || idOf(resource.key.map(column => row[column])) !== keyId)
                ) {
                    throw new LamassuLoaderError(
                        resource.name,
                        `answered key ${JSON.stringify(key)} with a row of another key`
                    );
                }
                memo.set(keyId, row);
            }
        }
        return new Map(keys.keys().map(keyId => [keyId, memo.get(keyId) as Row | null] as const));
    };

    const targetKey = (
        entry: TierEntry & { kind: 'visible' },
        row: Prepared
    ): { readonly id: string; readonly key: Key } | null => {
        const values = entry.via.map(column => row.raw[column]);
        if (values.includes(null)) {
            return null;
        }
        const target = policy.resources.get(entry.resource)!;
        return {
            id: idOf(values),
            key: freeze(
                Object.fromEntries(target.key.map((column, index) => [column, values[index]]))
            ),
        };
    };

    const verdictOf = (resource: CompiledResource, unit: Unit): Verdict =>
        buildVerdict(
            { resource: resource.name, key: unit.row.key, view: unit.view.name },
            unit.decided!,
            unit.denies,
            unit.allows
        );

    /**
     * Evaluates rows of one resource for some views, in tiers (SPEC.md, "Deciding a row and view").
     *
     * @param resource - resource the rows are of
     * @param rows - prepared rows
     * @param views - views to decide for every row
     * @param evaluation - normal (stops at the first decision), explain (evaluates every rule) or copy
     * @param call - the public call this evaluation is part of
     * @returns the units, row by row, view by view
     * @rejects {LamassuLoaderError} when a loader breaks its contract
     */
    const run = async (
        resource: CompiledResource,
        rows: readonly Prepared[],
        views: readonly CompiledView[],
        evaluation: Mode,
        call: Call
    ): Promise<Unit[]> => {
        const isExplain = evaluation === 'explain';
        const isCopy = evaluation === 'copy';
        const selfVisible = new Map<number, Map<Prepared, boolean>>();
        const units: Unit[] = [];
        const active: Unit[] = [];
        for (const row of rows) {
            for (const view of views) {
                const allowRules = inPlay(view, resource);
                const state = (rule: CompiledRule): RuleState => ({
                    outcome: isCopy && !rule.copySafe ? 'needs-fresh-row' : null,
                    value: { deps: new Set() },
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
                    verdict: null,
                    row,
                    view,
                };
                units.push(unit);
                if (scope !== null && !scope.has(view.id)) {
                    unit.decided = {
                        decision: 'deny',
                        decidedBy: { kind: 'outside-scope' },
                        tier: 0,
                    };
                    for (const rule of [...unit.denies, ...unit.allows]) {
                        rule.outcome = 'outside-scope';
                    }
                    continue;
                }
                const memo =
                    evaluation === 'normal'
                        ? verdictMemo.get(memoKey(resource, view, row))
                        : undefined;
                if (memo === undefined) {
                    active.push(unit);
                } else {
                    unit.verdict = memo;
                }
            }
        }

        let tier = 0;
        const visibleOf = (
            entry: TierEntry & { kind: 'visible' },
            factTier: number,
            row: Prepared
        ): boolean | undefined => {
            const target = targetKey(entry, row);
            if (target === null) {
                return false;
            }
            return entry.self
                ? selfVisible.get(factTier)?.get(row)
                : visibleMemo.get(`${entry.resource}.${entry.view}:${target.id}`);
        };
        const factOf = (row: Prepared, factTier: number): LoadedFact | undefined => {
            const entry = resource.tiers[factTier - 1]!;
            if (factTier > tier || !isSourced(resource, entry)) {
                return undefined;
            }
            if (entry.kind === 'viewer') {
                return viewerMemo.get(entry.name);
            }
            if (entry.kind === 'row') {
                return factMemo
                    .get(`${resource.name}.${entry.name}`)
                    ?.get(idOf(entry.key.map(column => row.raw[column])));
            }
            const visible = visibleOf(entry, factTier, row);
            return visible === undefined ? undefined : { value: visible, raw: visible };
        };
        const env = (row: Prepared): Env => ({
            row: row.values,
            rawRow: row.raw,
            fact: (factTier: number) => factOf(row, factTier),
            onCode: (code: CompiledCode) => {
                const id = `${code.resource}.${code.name}`;
                let use = call.code.get(id);
                if (use === undefined) {
                    use = { resource: code.resource, rule: code.name, keys: new Map() };
                    call.code.set(id, use);
                }
                if (!use.keys.has(row.keyId)) {
                    use.keys.set(row.keyId, row.key);
                }
            },
            now,
            subject,
        });
        const relevant = (unit: Unit): RuleState[] => {
            if (isExplain) {
                return [...unit.denies, ...unit.allows].filter(rule => rule.outcome === null);
            }
            if (unit.decided !== null) {
                return [];
            }
            return [...unit.denies, ...(unit.allowHeld === null ? unit.allows : [])].filter(
                rule => rule.outcome === null
            );
        };
        /**
         * Evaluates a rule again with the facts now available: at tier 0 always, later only if it waits on this tier.
         *
         * @param rule - the rule's state, updated in place
         * @param rowEnv - what the row can read
         * @returns its outcome afterwards
         */
        const reevaluate = (rule: RuleState, rowEnv: Env): RuleState['outcome'] => {
            if (tier !== 0 && (typeof rule.value === 'boolean' || !rule.value.deps.has(tier))) {
                return rule.outcome;
            }
            rule.value = evaluate(rule.rule.condition, rowEnv);
            if (rule.value === true) {
                rule.outcome = rule.rule.kind === 'deny' ? 'deny' : 'allow';
            } else if (rule.value === false) {
                rule.outcome = 'no';
            } else if (
                rule.rule.kind !== 'deny' &&
                [...rule.value.deps].every(dep => !isSourced(resource, resource.tiers[dep - 1]!))
            ) {
                // Only facts the gate has no source for could decide it: it can't hold
                rule.outcome = 'skipped';
                rule.missing = [...rule.value.deps]
                    .toSorted((a, b) => a - b)
                    .map(dep => resource.tiers[dep - 1]!.name);
            }
            return rule.outcome;
        };
        const allowed = (unit: Unit): Decision => {
            if (unit.unsafeDeny) {
                return { decision: 'recheck', decidedBy: { kind: 'needs-fresh-row' }, tier };
            }
            const held = unit.allowHeld;
            return {
                decision: 'allow',
                decidedBy:
                    held === null
                        ? { kind: 'unbounded-service' }
                        : { kind: held.rule.kind as 'allow' | 'near', rule: held.rule.name },
                tier,
            };
        };
        const step = (unit: Unit): void => {
            const rowEnv = env(unit.row);
            for (const rule of unit.denies) {
                if (rule.outcome === null && (isExplain || unit.decided === null)) {
                    reevaluate(rule, rowEnv);
                }
            }
            if (unit.decided === null) {
                const held = unit.denies.find(rule => rule.outcome === 'deny');
                if (held !== undefined) {
                    unit.decided = {
                        decision: 'deny',
                        decidedBy: { kind: 'deny', rule: held.rule.name },
                        tier,
                    };
                }
            }
            // Only while choosing does a rule that holds become the one that held; explain evaluates the rest anyway
            const isChoosing = unit.decided === null && unit.allowHeld === null;
            for (const rule of unit.allows) {
                const isEvaluated = isExplain || (isChoosing && unit.allowHeld === null);
                if (!isEvaluated || rule.outcome !== null) {
                    continue;
                }
                const outcome = reevaluate(rule, rowEnv);
                if (isChoosing && outcome === 'allow' && unit.allowHeld === null) {
                    unit.allowHeld = rule;
                }
            }
            if (unit.decided !== null) {
                return;
            }
            const isPendingDeny = unit.denies.some(rule => rule.outcome === null);
            if (play === 'unbounded' || unit.allowHeld !== null) {
                if (!isPendingDeny) {
                    unit.decided = allowed(unit);
                }
            } else if (unit.allows.every(rule => rule.outcome !== null)) {
                if (!unit.unsafeAllow) {
                    unit.decided = { decision: 'deny', decidedBy: { kind: 'no-allow' }, tier };
                } else if (!isPendingDeny) {
                    unit.decided = {
                        decision: 'recheck',
                        decidedBy: { kind: 'needs-fresh-row' },
                        tier,
                    };
                }
            }
        };

        for (const unit of active) {
            step(unit);
        }
        let open = active.filter(unit => relevant(unit).length > 0);
        for (tier = 1; tier <= resource.tiers.length && open.length > 0; tier++) {
            const entry = resource.tiers[tier - 1]!;
            const needing = new Set<Prepared>();
            for (const unit of open) {
                if (
                    relevant(unit).some(
                        rule => typeof rule.value !== 'boolean' && rule.value.deps.has(tier)
                    )
                ) {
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
            open = open.filter(unit => relevant(unit).length > 0);
        }

        for (const unit of units) {
            if (unit.verdict !== null) {
                continue;
            }
            unit.verdict = verdictOf(resource, unit);
            if (evaluation === 'normal') {
                verdictMemo.set(memoKey(resource, unit.view, unit.row), unit.verdict);
            }
        }
        return units;
    };

    /**
     * Loads a tier's fact for the rows that need it. A delegation decides the target view in a nested evaluation: of
     * the rows themselves for a self-delegation, or of the target rows loaded by key, recording each key's result.
     *
     * @param resource - the rows' resource
     * @param entry - the tier's fact
     * @param tier - the tier's number, which self-delegation results are recorded under
     * @param rows - rows needing it
     * @param selfVisible - the evaluation's self-delegation results, by tier, to record into
     * @param call - the public call this load is part of
     * @rejects {LamassuLoaderError} when a loader breaks its contract
     */
    const load = async (
        resource: CompiledResource,
        entry: TierEntry,
        tier: number,
        rows: readonly Prepared[],
        selfVisible: Map<number, Map<Prepared, boolean>>,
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
                rows.map(row => prepare(target, row.raw, columns)),
                [view],
                'normal',
                call
            );
            selfVisible.set(
                tier,
                new Map(
                    rows.map((row, index) => [row, units[index]!.verdict!.decision === 'allow'])
                )
            );
            return;
        }
        const keys = new Map<string, Key>();
        for (const row of rows) {
            const key = targetKey(entry, row);
            if (key !== null && !visibleMemo.has(`${view.id}:${key.id}`) && !keys.has(key.id)) {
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
            found.map(([, row]) => prepare(target, row, columns, loaderFail(target))),
            [view],
            'normal',
            call
        );
        for (const keyId of keys.keys()) {
            visibleMemo.set(`${view.id}:${keyId}`, false);
        }
        for (const [index, [keyId]] of found.entries()) {
            visibleMemo.set(`${view.id}:${keyId}`, units[index]!.verdict!.decision === 'allow');
        }
    };

    const flush = (call: Call): void => {
        for (const use of call.code.values()) {
            audit({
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
     * @returns the prepared rows, and the units row by row, view by view
     * @rejects {LamassuUsageError} when rows isn't an array
     * @rejects {LamassuRowError} for a bad row
     */
    const decide = async (
        resource: CompiledResource,
        rows: readonly unknown[],
        views: readonly CompiledView[],
        evaluation: Mode,
        fail?: (column: string, message: string) => Error
    ): Promise<{ readonly prepared: readonly Prepared[]; readonly units: readonly Unit[] }> => {
        if (!isList(rows)) {
            throw new LamassuUsageError('rows must be an array');
        }
        const columns = columnsFor(resource, views, evaluation);
        for (const view of views) {
            for (const column of view.columns) {
                columns.add(column);
            }
        }
        const prepared = rows.map(row => prepare(resource, row, columns, fail));
        const call: Call = { code: new Map() };
        try {
            return { prepared, units: await run(resource, prepared, views, evaluation, call) };
        } finally {
            flush(call);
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
        if (mine.slice(0, required).some(unit => unit.verdict?.decision !== 'allow')) {
            return null;
        }
        const value = pick(
            row.raw,
            mine.slice(0, required).flatMap(unit => unit.view.columns)
        );
        const views: Record<string, unknown> = {};
        for (const unit of mine.slice(required)) {
            views[unit.view.name] =
                unit.verdict?.decision === 'allow'
                    ? freeze({ granted: true, value: freeze(pick(row.raw, unit.view.columns)) })
                    : freeze({ granted: false });
        }
        value.views = freeze(views);
        return freeze(value);
    };

    const gated = async (
        resourceName: string,
        rows: readonly Row[],
        request: ViewRequest,
        fail?: (column: string, message: string) => Error
    ): Promise<{
        readonly results: readonly (Row | null)[];
        readonly units: readonly Unit[];
        readonly required: number;
        readonly views: number;
    }> => {
        const resource = resourceOf(policy, resourceName);
        const { required, optional } = viewRequest(resource, request);
        const views = [...required, ...optional];
        const { prepared, units } = await decide(resource, rows, views, 'normal', fail);
        return {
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

    return {
        filter: async (resourceName, rows, request) => {
            const { results } = await gated(resourceName, rows, request);
            const visible = results.filter((row): row is Row => row !== null);
            return freeze({
                visible: freeze(visible),
                deniedCount: results.length - visible.length,
            });
        },
        require: async (resourceName, rows, request) => {
            const { results, units, required, views } = await gated(resourceName, rows, request);
            const denied = units.filter(
                (unit, index) => index % views < required && unit.verdict?.decision !== 'allow'
            );
            if (denied.length > 0) {
                throw new LamassuDeniedError(denied.map(unit => unit.verdict!));
            }
            return freeze(results as Row[]);
        },
        read: async (resourceName, key, request) => {
            const resource = resourceOf(policy, resourceName);
            viewRequest(resource, request);
            if (!isRecord(key)) {
                throw new LamassuUsageError(
                    `read needs a key object: { ${resource.key.join(', ')} }`
                );
            }
            for (const column of Object.keys(key)) {
                if (!resource.key.includes(column)) {
                    throw new LamassuUsageError(`${column} isn't a key column of ${resource.name}`);
                }
            }
            const prepared = prepare(
                resource,
                key,
                new Set(resource.key),
                (column, message) => new LamassuUsageError(`key ${column} ${message}`)
            );
            const loaded = await loadRows(resource, new Map([[prepared.keyId, prepared.key]]));
            const row = loaded.get(prepared.keyId) as Row | null;
            if (row === null) {
                return freeze({ found: false as const });
            }
            const { results } = await gated(resourceName, [row], request, loaderFail(resource));
            const [value] = results;
            return value === null || value === undefined
                ? freeze({ found: false as const })
                : freeze({ found: true as const, value });
        },
        explain: async (resourceName, rows, names) => {
            const resource = resourceOf(policy, resourceName);
            const views = viewList(resource, names);
            const { units } = await decide(resource, rows, views, 'explain');
            return freeze(units.map(unit => unit.verdict!));
        },
        fromCopies: async (resourceName, copies, names) => {
            const resource = resourceOf(policy, resourceName);
            const views = viewList(resource, names);
            const { prepared, units } = await decide(resource, copies, views, 'copy');
            const allowed: Row[] = [];
            const denied: Key[] = [];
            const recheck: Key[] = [];
            for (const [index, row] of prepared.entries()) {
                const mine = units.slice(index * views.length, (index + 1) * views.length);
                if (mine.some(unit => unit.verdict?.decision === 'deny')) {
                    denied.push(row.key);
                } else if (mine.every(unit => unit.verdict?.decision === 'allow')) {
                    allowed.push(output(row, mine, mine.length)!);
                } else {
                    recheck.push(row.key);
                }
            }
            return freeze({
                allowed: freeze(allowed),
                denied: freeze(denied),
                recheck: freeze(recheck),
            });
        },
        unsafeBypass: (resourceName, rows, bypass) => {
            if (
                !isRecord(bypass) ||
                typeof bypass.reason !== 'string' ||
                bypass.reason.trim() === ''
            ) {
                throw new LamassuUsageError(
                    'unsafeBypass needs a reason, which goes to the audit sink'
                );
            }
            if (!isList(rows)) {
                throw new LamassuUsageError('rows must be an array');
            }
            const resource = resourceOf(policy, resourceName);
            const keys = rows.map(row => prepare(resource, row, new Set(resource.key)).key);
            audit({
                kind: 'bypass',
                resource: resource.name,
                keys: freeze(keys),
                reason: bypass.reason,
                principal,
                now,
            });
            return freeze([...rows]);
        },
    };
};
