import type { Scope } from '#internal/lib/scope.js';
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
 * Fetches candidate rows for `page` and `countVisible` (SPEC.md section 7.7).
 */
export type RuntimeFetcher = (
    request: CandidateRequest
) => Promise<readonly unknown[]> | readonly unknown[];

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
     * Gates rows as `filter` does, returning each row's key and result in order: the row as returned, or `null` when
     * denied. The key is read from the gate's snapshot of the row.
     */
    readonly decide: (
        resource: string,
        rows: readonly unknown[],
        request: PageViews
    ) => Promise<readonly { readonly key: Key; readonly result: Row | null }[]>;
}

interface PageViews {
    readonly views: readonly string[];
    readonly optional?: readonly string[];
}

interface Walk extends PageViews {
    readonly fetch: RuntimeFetcher;
    readonly after?: Key | null;
    readonly batchSize?: number;
    readonly maxFetches: number;
}

/**
 * The paging calls of a gate, untyped (SPEC.md section 7.7).
 */
export interface Paging {
    readonly page: (
        resource: string,
        options: Walk & { readonly limit: number }
    ) => Promise<{ readonly visible: readonly Row[]; readonly nextCursor: Key | null }>;
    readonly countVisible: (
        resource: string,
        options: Walk & { readonly batchSize: number }
    ) => Promise<{ readonly count: number; readonly nextCursor: Key | null }>;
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
    ): Promise<{ readonly count: number; readonly nextCursor: Key | null }> => {
        const keyColumns = await gate.keyColumns(resource, options);
        const { fetch, after = null, batchSize = limit, maxFetches } = options;
        if (!isPositiveInteger(batchSize)) {
            throw new LamassuUsageError('batchSize must be a positive integer');
        }
        // A bound the caller can't see the end of would let a fetcher that never ends run forever
        if (!isPositiveInteger(maxFetches)) {
            throw new LamassuUsageError('maxFetches must be a positive integer');
        }
        if (
            after !== null &&
            (Object.keys(after).length !== keyColumns.length ||
                keyColumns.some(column => !Object.hasOwn(after, column)))
        ) {
            throw new LamassuUsageError(
                `after must be a key of ${resource}: { ${keyColumns.join(', ')} }`
            );
        }
        // A cursor comes from the client: a value of another type would reach the fetcher's query
        const start = after === null ? null : gate.checkKey(resource, after, 'after');
        const idOf = (key: Key): string => JSON.stringify(keyColumns.map(column => key[column]));
        // Every key the walk has passed, `after` included: a fetcher returning one again doesn't advance, and would
        // loop forever or count a row twice
        const passed = new Set(start === null ? [] : [idOf(start)]);
        const scope = await gate.scope(resource, { views: options.views });
        let count = 0;
        let cursor = start;
        for (let fetches = 0; fetches < maxFetches; fetches++) {
            const candidates: unknown = await fetch(
                Object.freeze({ after: cursor, limit: batchSize, scope })
            );
            if (!Array.isArray(candidates) || candidates.length > batchSize) {
                throw new LamassuLoaderError(
                    `${resource} fetch`,
                    `must return a list of at most the ${batchSize} rows asked for`
                );
            }
            const results = await gate.decide(resource, candidates, options);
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
                    return { count, nextCursor: isEnd ? null : cursor };
                }
            }
            if (isLast) {
                return { count, nextCursor: null };
            }
        }
        return { count, nextCursor: cursor };
    };

    return {
        page: async (
            resource: string,
            options: Walk & { readonly limit: number }
        ): Promise<{ readonly visible: readonly Row[]; readonly nextCursor: Key | null }> => {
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
        ): Promise<{ readonly count: number; readonly nextCursor: Key | null }> => {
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
            const scope = await gate.scope(resource, options);
            if (!scope.exact) {
                throw new LamassuUsageError(
                    `countExact needs an exact scope, and ${resource} is widened at ${scope.widened.map(leaf => leaf.path).join(', ')}`
                );
            }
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
