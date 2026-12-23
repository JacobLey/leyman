import type {
    InfiniteData,
    InfiniteQueryExecuteOptions,
    QueryClient,
    QueryExecuteOptions,
    QueryFunctionContext,
} from '@tanstack/react-query';
import type { Walk } from './walk.js';

export declare const typeCache: unique symbol;

export type QueryFunctionContextWithParams<
    TParams,
    TPageParam,
    TQueryKey extends readonly unknown[],
> = QueryFunctionContext<TQueryKey, TPageParam> & {
    params: TParams;
};

export type OverriddenQueryFilterFields = 'exact' | 'queryKey';

export type OverriddenUseQueryFields = 'queryFn' | 'queryKey' | 'select';

/**
 * `T` with fields `K` typed `never` rather than only omitted, so options held in a variable can't carry them either.
 *
 * @template T - options
 * @template K - forbidden fields
 */
export type Forbid<T, K extends PropertyKey> = Omit<T, K> & Partial<Record<K, never>>;

/**
 * Fields that change how one call hashes the key: `queryHash` and `queryKeyHashFn` directly, and `_defaulted` by
 * skipping the client's defaults, its `queryKeyHashFn` included. Any of them stores the call's data under a hash
 * that every other lookup of the params misses (`getQueryData`, `setQueryData`, a later `query`, other hooks), so
 * it would load again and writes would be lost. A custom `queryKeyHashFn` belongs on the client (`defaultOptions`
 * or `setQueryDefaults`), which every lookup reads.
 */
export type KeyHashFields = '_defaulted' | 'queryHash' | 'queryKeyHashFn';

/**
 * Options of a TanStack call, minus the fields computed from params (`TFields`), and with {@link KeyHashFields} forbidden.
 *
 * @template T - TanStack options
 * @template TFields - fields computed from params
 */
export type ComputedOptions<T, TFields extends PropertyKey> = Forbid<
    Omit<T, TFields>,
    KeyHashFields
>;

export type OverriddenUseInfiniteQueryFields =
    | 'getNextPageParam'
    | 'getPreviousPageParam'
    | 'initialPageParam'
    | 'queryFn'
    | 'queryKey'
    | 'select';

/**
 * Options for loading a resource with `queryClient.query`, minus the fields computed from params.
 *
 * @template TData - return type of base `queryFn`
 * @template TQueryKey - type of TanstackQuery key computed from params
 */
export type ResourceFetchOptions<TData, TQueryKey extends readonly unknown[]> = ComputedOptions<
    QueryExecuteOptions<TData, unknown, TData, TData, TQueryKey>,
    OverriddenUseQueryFields
>;

/**
 * {@link ResourceFetchOptions}, plus whether to refetch stale cached data in the background.
 *
 * @template TData - return type of base `queryFn`
 * @template TQueryKey - type of TanstackQuery key computed from params
 */
export type ResourceEnsureOptions<
    TData,
    TQueryKey extends readonly unknown[],
> = ResourceFetchOptions<TData, TQueryKey> & {
    revalidateIfStale?: boolean;
};

/**
 * {@link ResourceFetchOptions}, plus normalized-react-query's own options.
 *
 * @template TData - return type of base `queryFn`
 * @template TPropagatedData - data after propagation
 * @template TSelected - data after `select`
 * @template TQueryKey - type of TanstackQuery key computed from params
 */
export type ResourceQueryOptions<
    TData,
    TPropagatedData,
    TSelected,
    TQueryKey extends readonly unknown[],
> = ResourceFetchOptions<TData, TQueryKey> & {
    select?: ((data: TPropagatedData) => TSelected) | undefined;
    awaitLinks?: boolean | undefined;
};

/**
 * Options for loading an infinite query with `queryClient.infiniteQuery`, minus the fields computed from params.
 *
 * @template TData - return type of base `queryFn`
 * @template TQueryKey - type of TanstackQuery key computed from params
 * @template TPageParam - type of page params
 */
export type InfiniteFetchOptions<
    TData,
    TQueryKey extends readonly unknown[],
    TPageParam,
> = ComputedOptions<
    InfiniteQueryExecuteOptions<
        TData,
        unknown,
        InfiniteData<TData, TPageParam>,
        TQueryKey,
        TPageParam
    >,
    OverriddenUseInfiniteQueryFields
>;

/**
 * {@link InfiniteFetchOptions}, plus normalized-react-query's own options.
 *
 * @template TData - return type of base `queryFn`
 * @template TPropagatedData - data of each page after propagation
 * @template TSelected - data after `select`
 * @template TQueryKey - type of TanstackQuery key computed from params
 * @template TPageParam - type of page params
 */
export type InfiniteQueryOptions<
    TData,
    TPropagatedData,
    TSelected,
    TQueryKey extends readonly unknown[],
    TPageParam,
> = InfiniteFetchOptions<TData, TQueryKey, TPageParam> & {
    select?: ((data: InfiniteData<TPropagatedData, TPageParam>) => TSelected) | undefined;
    awaitLinks?: boolean | undefined;
};

/**
 * {@link InfiniteFetchOptions}, plus whether to refetch stale cached data in the background.
 *
 * @template TData - return type of base `queryFn`
 * @template TQueryKey - type of TanstackQuery key computed from params
 * @template TPageParam - type of page params
 */
export type InfiniteEnsureOptions<
    TData,
    TQueryKey extends readonly unknown[],
    TPageParam,
> = InfiniteFetchOptions<TData, TQueryKey, TPageParam> & {
    revalidateIfStale?: boolean;
};

/**
 * Options of `link()`: the ensure options of the linked query, minus `initialData`, plus `isolateErrors`.
 *
 * `propagate` runs whenever the parent's data is read, so `initialData` there would seed the linked query on
 * the first read only, timestamped at that read rather than when the parent's data was fetched. To fill a linked
 * query from the parent's data, `populate` it in the parent's `queryFn`, where every fetch writes it.
 *
 * @template TEnsureOptions - ensure options of the linked query
 */
export type LinkOptions<TEnsureOptions> = Forbid<
    TEnsureOptions,
    'initialData' | 'initialDataUpdatedAt'
> & {
    isolateErrors?: boolean | undefined;
};

export interface InfiniteSet<TData, TPageParam> {
    page: TData;
    pageParam: TPageParam;
}

export interface LinksActive {
    readonly client: QueryClient;
    readonly walk: Walk;
    // `null` when nobody waits for links (e.g. hooks), so their promises aren't kept
    readonly prefetches: Promise<unknown>[] | null;
    readonly revalidateIfStale: boolean;
    // A link's failure is kept from whoever started the walk: nobody waits for it, or a link above sets `isolateErrors`
    readonly isIsolated: boolean;
    // Made by a hook, whose `select` may run on any render
    readonly isHook: boolean;
}
