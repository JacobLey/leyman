import type { Scope, Widened } from '#internal/lib/scope.js';
import type { TypeInfo } from '#internal/lib/types.js';
import type { Key } from '#internal/lib/verdict.js';
import { LamassuLoaderError, LamassuUsageError } from '#internal/lib/errors.js';

type Row = Readonly<Record<string, unknown>>;

/**
 * One column a page is ordered by (SPEC.md section 7.7): a key column or a column of a required view, never a set.
 * `nulls` says where a nullable column's nulls go, and is given exactly when the column is nullable.
 *
 * @template C - the column's name
 */
export interface PageOrder<C extends string = string> {
    readonly column: C;
    readonly direction: 'asc' | 'desc';
    readonly nulls?: 'first' | 'last';
}

/**
 * What a fetcher is asked for: at most `limit` candidate rows that come strictly after the position `after` (from the
 * start for `null`). With an `order`, the rows come in that order, then by key ascending, and a position is the key and
 * the order columns' values; without one (`[]`), the order is the fetcher's own and a position is the key. It may use
 * the scope to select fewer.
 *
 * @template K - a position: the resource's key, and the order columns
 */
export interface CandidateRequest<K = Key> {
    readonly after: K | null;
    readonly limit: number;
    readonly scope: Scope;
    readonly order: readonly PageOrder[];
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
     * Seals the position of the last candidate looked at into the cursor the call returns.
     */
    readonly seal: (key: K) => string | Promise<string>;
    /**
     * Opens a cursor `seal` made, back into its position. It throws when the cursor isn't one it sealed: the call then
     * fails with `LamassuUsageError`, and a position it returns is checked as `after` is.
     */
    readonly open: (cursor: string) => unknown;
}

/**
 * How a walk's cursors cross to the caller: sealed by the app, or as plain positions. `'unsafePlain'` hands out the key
 * of a row the principal may not see, and in an ordered page its order columns' values, and takes any position back:
 * only for a caller that is the app itself, such as a job.
 *
 * @template K - a position: the resource's key, and the order columns
 */
export type CursorMode<K = Key> = 'unsafePlain' | CursorSeal<K>;

/**
 * Fetches candidates for `page` and `countVisible` (SPEC.md section 7.7): rows, or `{ keys }` for the gate to load.
 */
export type RuntimeFetcher = (
    request: CandidateRequest
) => CandidateAnswer | Promise<CandidateAnswer>;

/**
 * What a fetcher returns: the candidate rows, or only their positions, `{ keys }`, whose rows the gate loads by key
 * through the resource's `load`, as `fromKeys` does. Keys suit a query the gate has no say over (a join), whose other
 * columns may come from another row. In an ordered page each holds the order columns too, which the walk goes on from
 * whether or not the row is still there.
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
     * Checks the resource, that the request has only the fields the call takes (in code-unit order), and the views asked
     * for; returns the resource's key columns and the columns a page may be ordered by: the key columns and those of the
     * required views, with their types.
     */
    readonly columnsOf: (
        resource: string,
        request: PageViews,
        call: string,
        fields: readonly string[]
    ) => Promise<{
        readonly key: readonly string[];
        readonly orderable: ReadonlyMap<string, TypeInfo>;
    }>;
    /**
     * Checks the values of a position that names exactly `columns`, each of its type, and returns them as rules read
     * them.
     *
     * @throws {LamassuUsageError} naming the column whose value isn't of its type
     */
    readonly checkPosition: (
        resource: string,
        position: Key,
        columns: readonly string[],
        label: string
    ) => Key;
    /**
     * Where the policy alone widens the scope of some views for this principal's kind (`describePolicy`'s scope
     * exactness), whatever its viewer facts: each leaf once.
     */
    readonly staticWidening: (resource: string, views: readonly string[]) => readonly Widened[];
    /**
     * Checks every row as `filter` does, reading its values once, as rules read them (at least the key and the
     * required views' columns); then hands each row's values to `isAdmitted`, in order, and gates the rows it admits as
     * `filter` does. Returns the result of each row admitted, in order: the row as returned, or `null` when denied.
     */
    readonly decide: (
        resource: string,
        rows: readonly unknown[],
        request: PageViews,
        isAdmitted: (values: Row) => boolean
    ) => Promise<readonly (Row | null)[]>;
    /**
     * Reads `columns` (the key's and the order's) of each object, and nothing else, checking every one; then hands
     * each one's values to `isAdmitted`, in order, loads the rows of those it admits by key through the resource's `load`,
     * and gates them as `decide` does. A key with no row is denied.
     *
     * @throws {LamassuLoaderError} for a key that isn't valid
     * @throws {LamassuUsageError} when the gate has no `load` for the resource
     */
    readonly decideKeys: (
        resource: string,
        keys: readonly unknown[],
        request: PageViews,
        columns: readonly string[],
        isAdmitted: (values: Row) => boolean
    ) => Promise<readonly (Row | null)[]>;
}

interface PageViews {
    readonly views: readonly string[];
    readonly optional?: readonly string[];
}

interface Walk extends PageViews {
    readonly fetch: RuntimeFetcher;
    readonly order?: unknown;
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

// The fields of a page's request, and of a count's, in code-unit order. A count has no order, since a cursor of an
// ordered page would not continue it, and keeps no rows, so it has no optional views
const pageFields: readonly string[] = [
    'after',
    'batchSize',
    'cursor',
    'fetch',
    'limit',
    'maxFetches',
    'optional',
    'order',
    'views',
];
const countFields: readonly string[] = [
    'after',
    'batchSize',
    'cursor',
    'fetch',
    'maxFetches',
    'views',
];

const isPositiveInteger = (value: unknown): value is number =>
    Number.isSafeInteger(value) && (value as number) > 0;

const orderFields = new Set(['column', 'direction', 'nulls']);

/**
 * Checks a page's `order` (SPEC.md section 7.7).
 *
 * @param order - the `order` option
 * @param orderable - the columns that may be ordered by, with their types
 * @returns the order, frozen, `[]` for none
 * @throws {LamassuUsageError} for an entry that isn't `{ column, direction, nulls? }`, a column that isn't a key
 * column or a required view's, a set column, a column twice, or `nulls` given for a column that is never null or
 * missing for one that may be
 */
export const checkOrder = (
    order: unknown,
    orderable: ReadonlyMap<string, TypeInfo>
): readonly PageOrder[] => {
    if (order === undefined) {
        return [];
    }
    if (!Array.isArray(order)) {
        throw new LamassuUsageError('order must be an array of { column, direction, nulls? }');
    }
    const seen = new Set<unknown>();
    return Object.freeze(
        order.map((entry: unknown, index): PageOrder => {
            const at = `order[${index}]`;
            if (
                typeof entry !== 'object' ||
                entry === null ||
                Array.isArray(entry) ||
                Object.keys(entry).some(field => !orderFields.has(field))
            ) {
                throw new LamassuUsageError(`${at} must be { column, direction, nulls? }`);
            }
            const { column, direction, nulls } = entry as Partial<Record<string, unknown>>;
            const type = orderable.get(column as string);
            // A column the caller can't read would show its values through the order of the rows it can
            if (type === undefined) {
                throw new LamassuUsageError(
                    `${at}.column must be a key column or a column of a required view`
                );
            }
            if (type.kind !== 'scalar') {
                throw new LamassuUsageError(
                    `${at}.column ${String(column)} is a set, which has no order`
                );
            }
            if (seen.has(column)) {
                throw new LamassuUsageError(`${at}.column ${String(column)} is ordered by twice`);
            }
            seen.add(column);
            if (direction !== 'asc' && direction !== 'desc') {
                throw new LamassuUsageError(`${at}.direction must be 'asc' or 'desc'`);
            }
            if (!type.nullable) {
                if (Object.hasOwn(entry, 'nulls')) {
                    throw new LamassuUsageError(
                        `${at} may not have nulls: ${String(column)} is never null`
                    );
                }
                return Object.freeze({ column: column as string, direction });
            }
            // Postgres puts nulls last ascending and first descending: the choice is always the caller's
            if (nulls !== 'first' && nulls !== 'last') {
                throw new LamassuUsageError(
                    `${at}.nulls must be 'first' or 'last': ${String(column)} may be null`
                );
            }
            return Object.freeze({ column: column as string, direction, nulls });
        })
    );
};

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
     * or a row whose key it returned before in this walk, or was asked to come after, at a position it had then
     */
    const walk = async (
        resource: string,
        options: Walk,
        limit: number | null,
        onVisible: (row: Row) => void
    ): Promise<{ readonly count: number; readonly nextCursor: Cursor | null }> => {
        const { key: keyColumns, orderable } = await gate.columnsOf(
            resource,
            options,
            limit === null ? 'countVisible' : 'page',
            limit === null ? countFields : pageFields
        );
        const order = checkOrder(options.order, orderable);
        // A position: the key, then the order columns the key doesn't hold
        const columns = [
            ...keyColumns,
            ...order.map(entry => entry.column).filter(column => !keyColumns.includes(column)),
        ];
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
                Object.keys(after).length !== columns.length ||
                columns.some(column => !Object.hasOwn(after, column)))
        ) {
            throw new LamassuUsageError(
                `after must be a ${order.length === 0 ? 'key' : 'position'} of ${resource}: { ${columns.join(', ')} }`
            );
        }
        // A cursor comes from the client: a value of another type would reach the fetcher's query
        const start =
            after === null ? null : gate.checkPosition(resource, after as Key, columns, 'after');
        const idOf = (values: Row): string =>
            JSON.stringify(keyColumns.map(column => values[column]));
        const keyOf = (values: Row): Key =>
            Object.fromEntries(keyColumns.map(column => [column, values[column]]));
        const positionOf = (values: Row): Key =>
            Object.freeze(Object.fromEntries(columns.map(column => [column, values[column]])));
        const positionIdOf = (values: Row): string =>
            JSON.stringify(columns.map(column => values[column]));
        // Every key the walk was handed, `after`'s included, with every position it was handed at. A key again at a
        // position it had is a fetcher that didn't advance, which would loop or count a row twice. A key at another
        // position is a row whose order values changed between fetches (only an ordered walk has any): it was already
        // gated where first seen, so it is skipped
        const seen = new Map<string, Set<string>>();
        if (start !== null) {
            seen.set(idOf(start), new Set([positionIdOf(start)]));
        }
        const isNew = (values: Row): boolean => {
            const id = idOf(values);
            const at = positionIdOf(values);
            const positions = seen.get(id);
            if (positions === undefined) {
                seen.set(id, new Set([at]));
                return true;
            }
            if (positions.has(at)) {
                throw new LamassuLoaderError(
                    `${resource} fetch`,
                    `returned the key ${JSON.stringify(keyOf(values))} again at a position it had: each batch must come after every position before it`
                );
            }
            positions.add(at);
            return false;
        };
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
                Object.freeze({ after: cursor, limit: batchSize, scope, order })
            );
            const keys = keysOf(answer);
            const candidates = keys ?? answer;
            if (!Array.isArray(candidates) || candidates.length > batchSize) {
                throw new LamassuLoaderError(
                    `${resource} fetch`,
                    `must return a list of at most the ${batchSize} rows asked for, or { keys } of as many`
                );
            }
            // Each candidate's values, and whether it is gated, in order
            const read: { readonly values: Row; readonly isAdmitted: boolean }[] = [];
            const isAdmitted = (values: Row): boolean => {
                const isFirst = isNew(values);
                read.push({ values, isAdmitted: isFirst });
                return isFirst;
            };
            const results =
                keys === null
                    ? await gate.decide(resource, candidates, options, isAdmitted)
                    : await gate.decideKeys(resource, candidates, options, columns, isAdmitted);
            const isLast = candidates.length < batchSize;
            let decided = 0;
            for (const [index, candidate] of read.entries()) {
                // A skipped candidate still moves the walk on: the next fetch comes after its position
                cursor = positionOf(candidate.values);
                let result: Row | null = null;
                if (candidate.isAdmitted) {
                    result = results[decided]!;
                    decided += 1;
                }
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
            await gate.columnsOf(resource, options, 'countExact', ['count', 'views']);
            // Judged from the policy, never from this request's facts: an endpoint that counts either works for every
            // principal of a kind or for none. A scope exact by the policy is exact at run time.
            const widened = gate.staticWidening(resource, options.views);
            if (widened.length > 0) {
                throw new LamassuUsageError(
                    `countExact needs an exact scope, and ${resource} is widened at ${widened.map(leaf => leaf.path).join(', ')}`
                );
            }
            const scope = await gate.scope(resource, { views: options.views });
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
