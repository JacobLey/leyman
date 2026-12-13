import type { Scope, Widened } from '#internal/lib/scope.js';
import type { Key } from '#internal/lib/verdict.js';
import { LamassuLoaderError, LamassuUsageError } from '#internal/lib/errors.js';

type Row = Readonly<Record<string, unknown>>;

/**
 * What a fetcher is asked for: at most `limit` candidate rows that come after the key `after` (from the start for
 * `null`), in the fetcher's own order. It may use the scope to select fewer.
 *
 * @template K - the resource's key
 */
export interface CandidateRequest<K = Key> {
    readonly after: K | null;
    readonly limit: number;
    readonly scope: Scope;
}

/**
 * Seals the cursors `page` and `countVisible` hand out, and opens those handed back (SPEC.md section 7.7). A cursor names
 * a row the principal may not see, and comes back from a client that may have changed it, so the app seals it with a
 * secret of its own (an authenticated cipher such as AES-GCM); the gate holds none.
 *
 * @template K - the resource's key
 */
export interface CursorSeal<K = Key> {
    /**
     * Seals the key of the last candidate looked at into the cursor the call returns.
     */
    readonly seal: (key: K) => string | Promise<string>;
    /**
     * Opens a cursor `seal` made, back into its key. It throws when the cursor isn't one it sealed: the call then fails
     * with `LamassuUsageError`, and a key it returns is checked as `read` checks its key.
     */
    readonly open: (cursor: string) => unknown;
}

/**
 * How a walk's cursors cross to the caller: sealed by the app, or as plain keys. `'unsafePlain'` hands out the key of a
 * row the principal may not see, and takes any key back: only for a caller that is the app itself, such as a job.
 *
 * @template K - the resource's key
 */
export type CursorMode<K = Key> = 'unsafePlain' | CursorSeal<K>;

/**
 * Fetches candidates for `page` and `countVisible` (SPEC.md section 7.7): rows, or `{ keys }` for the gate to load.
 */
export type RuntimeFetcher = (
    request: CandidateRequest
) => CandidateAnswer | Promise<CandidateAnswer>;

/**
 * What a fetcher returns: the candidate rows, or only their keys, `{ keys }`, which the gate loads through the
 * resource's `load`, as `fromKeys` does. Keys suit a query the gate has no say over (a join), whose other columns may
 * come from another row.
 *
 * @template Candidate - a row
 * @template K - a key
 */
export type CandidateAnswer<Candidate = unknown, K = unknown> =
    | readonly Candidate[]
    | { readonly keys: readonly K[] };

/**
 * What the paging calls need of the gate.
 */
export interface PagingGate {
    readonly scope: (
        resource: string,
        request: { readonly views: readonly string[] }
    ) => Promise<Scope>;
    /**
     * Checks the views asked for, and returns the resource's key columns.
     */
    readonly keyColumns: (resource: string, request: PageViews) => Promise<readonly string[]>;
    /**
     * Checks the values of a key that names exactly the key columns, as `read` checks its key.
     *
     * @throws {LamassuUsageError} naming the column whose value isn't of its type
     */
    readonly checkKey: (resource: string, key: Key, label: string) => Key;
    /**
     * Where the policy alone widens the scope of some views for this principal's kind (`describePolicy`'s scope
     * exactness), whatever its viewer facts: each leaf once.
     */
    readonly staticWidening: (resource: string, views: readonly string[]) => readonly Widened[];
    /**
     * Gates rows as `filter` does, returning each row's key and result in order: the row as returned, or `null` when
     * denied. The key is read from the gate's snapshot of the row.
     */
    readonly decide: (
        resource: string,
        rows: readonly unknown[],
        request: PageViews
    ) => Promise<readonly { readonly key: Key; readonly result: Row | null }[]>;
    /**
     * Loads rows by key through the resource's `load`, reading nothing else of each object, and gates them as
     * `decide` does; a key with no row is denied.
     *
     * @throws {LamassuLoaderError} for a key that isn't valid
     * @throws {LamassuUsageError} when the gate has no `load` for the resource
     */
    readonly decideKeys: (
        resource: string,
        keys: readonly unknown[],
        request: PageViews
    ) => Promise<readonly { readonly key: Key; readonly result: Row | null }[]>;
}

interface PageViews {
    readonly views: readonly string[];
    readonly optional?: readonly string[];
}

interface Walk extends PageViews {
    readonly fetch: RuntimeFetcher;
    readonly cursor: CursorMode;
    readonly after?: unknown;
    readonly batchSize?: number;
    readonly maxFetches: number;
}

type Cursor = string | Key;

/**
 * The paging calls of a gate, untyped (SPEC.md section 7.7).
 */
export interface Paging {
    readonly page: (
        resource: string,
        options: Walk & { readonly limit: number }
    ) => Promise<{ readonly visible: readonly Row[]; readonly nextCursor: Cursor | null }>;
    readonly countVisible: (
        resource: string,
        options: Walk & { readonly batchSize: number }
    ) => Promise<{ readonly count: number; readonly nextCursor: Cursor | null }>;
    readonly countExact: (
        resource: string,
        options: {
            readonly views: readonly string[];
            readonly count: (scope: Scope) => number | Promise<number>;
        }
    ) => Promise<number>;
}

const isPositiveInteger = (value: unknown): value is number =>
    Number.isSafeInteger(value) && (value as number) > 0;

/**
 * Reads a fetcher's answer of keys alone.
 *
 * @param answer - what the fetcher returned
 * @returns the `keys` of `{ keys }` (only that one field), else `null`
 */
const keysOf = (answer: unknown): unknown => {
    if (
        typeof answer === 'object' &&
        answer !== null &&
        !Array.isArray(answer) &&
        Object.hasOwn(answer, 'keys') &&
        Object.keys(answer).length === 1
    ) {
        return (answer as { readonly keys: unknown }).keys;
    }
    return null;
};

/**
 * Checks how a walk's cursors cross to the caller.
 *
 * @param mode - the `cursor` option
 * @returns the seal, or `null` for plain keys
 * @throws {LamassuUsageError} when it is neither a seal nor `'unsafePlain'`
 */
const sealOf = (mode: unknown): CursorSeal | null => {
    if (mode === 'unsafePlain') {
        return null;
    }
    if (
        typeof mode === 'object' &&
        mode !== null &&
        typeof (mode as Partial<CursorSeal>).seal === 'function' &&
        typeof (mode as Partial<CursorSeal>).open === 'function'
    ) {
        return mode as CursorSeal;
    }
    throw new LamassuUsageError(
        "cursor must be { seal, open }, functions that seal and open the cursor, or 'unsafePlain'"
    );
};

/**
 * Opens the cursor a call was handed.
 *
 * @param seal - the app's seal, `null` for plain keys
 * @param after - the `after` option
 * @returns the key it names, unchecked, or `null` to start from the beginning
 * @rejects {LamassuUsageError} when a sealed cursor isn't a string, or `open` throws
 */
const openCursor = async (seal: CursorSeal | null, after: unknown): Promise<unknown> => {
    if (seal === null || after === null) {
        return after;
    }
    if (typeof after !== 'string') {
        throw new LamassuUsageError('after must be a cursor a call returned, a string');
    }
    try {
        return await seal.open(after);
    } catch (error) {
        throw new LamassuUsageError("after can't be opened: it isn't a cursor this app sealed", {
            cause: error,
        });
    }
};
/**
 * Builds `page`, `countVisible` and `countExact` over a gate.
 *
 * @param gate - the gate's scope and decisions
 * @returns the three calls
 */
export const createPaging = (gate: PagingGate): Paging => {
    /**
     * Fetches and gates batches of candidates until `limit` rows are visible, a batch is short, or `maxFetches` ran.
     *
     * @param resource - the resource's name
     * @param options - the views, the fetcher, where to start and how much to fetch
     * @param limit - how many visible rows end the walk, `null` for no limit
     * @param onVisible - called with each visible row, in order
     * @returns how many rows were visible, and the cursor to continue from
     * @rejects {LamassuUsageError} when an option isn't valid
     * @rejects {LamassuLoaderError} when the fetcher returns something other than a list of at most `batchSize` rows,
     * or a row whose key it returned before in this walk or was asked to come after
     */
    const walk = async (
        resource: string,
        options: Walk,
        limit: number | null,
        onVisible: (row: Row) => void
    ): Promise<{ readonly count: number; readonly nextCursor: Cursor | null }> => {
        const keyColumns = await gate.keyColumns(resource, options);
        const { fetch, after: given = null, batchSize = limit, maxFetches } = options;
        if (!isPositiveInteger(batchSize)) {
            throw new LamassuUsageError('batchSize must be a positive integer');
        }
        // A bound the caller can't see the end of would let a fetcher that never ends run forever
        if (!isPositiveInteger(maxFetches)) {
            throw new LamassuUsageError('maxFetches must be a positive integer');
        }
        const seal = sealOf(options.cursor);
        const after = await openCursor(seal, given);
        if (
            after !== null &&
            (typeof after !== 'object' ||
                Array.isArray(after) ||
                Object.keys(after).length !== keyColumns.length ||
                keyColumns.some(column => !Object.hasOwn(after, column)))
        ) {
            throw new LamassuUsageError(
                `after must be a key of ${resource}: { ${keyColumns.join(', ')} }`
            );
        }
        // A cursor comes from the client: a value of another type would reach the fetcher's query
        const start = after === null ? null : gate.checkKey(resource, after as Key, 'after');
        const idOf = (key: Key): string => JSON.stringify(keyColumns.map(column => key[column]));
        // Every key the walk has passed, `after` included: a fetcher returning one again doesn't advance, and would
        // loop forever or count a row twice
        const passed = new Set(start === null ? [] : [idOf(start)]);
        const scope = await gate.scope(resource, { views: options.views });
        let count = 0;
        let cursor = start;
        const end = async (
            next: Key | null
        ): Promise<{ readonly count: number; readonly nextCursor: Cursor | null }> => {
            if (seal === null || next === null) {
                return { count, nextCursor: next };
            }
            const sealed: unknown = await seal.seal(next);
            if (typeof sealed !== 'string') {
                throw new LamassuUsageError('cursor.seal must return a string');
            }
            return { count, nextCursor: sealed };
        };
        for (let fetches = 0; fetches < maxFetches; fetches++) {
            const answer: unknown = await fetch(
                Object.freeze({ after: cursor, limit: batchSize, scope })
            );
            const keys = keysOf(answer);
            const candidates = keys ?? answer;
            if (!Array.isArray(candidates) || candidates.length > batchSize) {
                throw new LamassuLoaderError(
                    `${resource} fetch`,
                    `must return a list of at most the ${batchSize} rows asked for, or { keys } of as many`
                );
            }
            const results =
                keys === null
                    ? await gate.decide(resource, candidates, options)
                    : await gate.decideKeys(resource, candidates, options);
            for (const { key } of results) {
                const id = idOf(key);
                if (passed.has(id)) {
                    throw new LamassuLoaderError(
                        `${resource} fetch`,
                        `returned the key ${JSON.stringify(key)} again: each batch must come after every key before it`
                    );
                }
                passed.add(id);
            }
            const isLast = candidates.length < batchSize;
            for (const [index, { key, result }] of results.entries()) {
                cursor = key;
                if (result !== null) {
                    count += 1;
                    onVisible(result);
                }
                if (count === limit) {
                    const isEnd = isLast && index === candidates.length - 1;
                    return end(isEnd ? null : cursor);
                }
            }
            if (isLast) {
                return end(null);
            }
        }
        return end(cursor);
    };

    return {
        page: async (
            resource: string,
            options: Walk & { readonly limit: number }
        ): Promise<{ readonly visible: readonly Row[]; readonly nextCursor: Cursor | null }> => {
            if (!isPositiveInteger(options.limit)) {
                throw new LamassuUsageError('limit must be a positive integer');
            }
            const visible: Row[] = [];
            const { nextCursor } = await walk(resource, options, options.limit, row => {
                visible.push(row);
            });
            return Object.freeze({ visible: Object.freeze(visible), nextCursor });
        },
        countVisible: async (
            resource: string,
            options: Walk & { readonly batchSize: number }
        ): Promise<{ readonly count: number; readonly nextCursor: Cursor | null }> => {
            // Counted, not kept
            const { count, nextCursor } = await walk(resource, options, null, () => {});
            return Object.freeze({ count, nextCursor });
        },
        countExact: async (
            resource: string,
            options: {
                readonly views: readonly string[];
                readonly count: (scope: Scope) => number | Promise<number>;
            }
        ): Promise<number> => {
            await gate.keyColumns(resource, options);
            // Judged from the policy, never from this request's facts: an endpoint that counts either works for every
            // principal of a kind or for none. A scope exact by the policy is exact at run time.
            const widened = gate.staticWidening(resource, options.views);
            if (widened.length > 0) {
                throw new LamassuUsageError(
                    `countExact needs an exact scope, and ${resource} is widened at ${widened.map(leaf => leaf.path).join(', ')}`
                );
            }
            const scope = await gate.scope(resource, options);
            const counted: unknown = await options.count(scope);
            if (!Number.isSafeInteger(counted) || (counted as number) < 0) {
                throw new LamassuLoaderError(
                    `${resource} count`,
                    'must return a non-negative integer'
                );
            }
            return counted as number;
        },
    };
};
