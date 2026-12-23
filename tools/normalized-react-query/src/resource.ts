import type {
    QueryClient,
    QueryFunctionContext,
    SetDataOptions,
    SkipToken,
    UndefinedInitialDataOptions,
    Updater,
    UseQueryOptions,
    UseQueryResult,
    UseSuspenseQueryOptions,
    UseSuspenseQueryResult,
} from '@tanstack/react-query';
import type { Linked } from './lib/linked.js';
import type {
    ComputedOptions,
    LinkOptions,
    LinksActive,
    OverriddenUseQueryFields,
    QueryFunctionContextWithParams,
    ResourceEnsureOptions,
    ResourceFetchOptions,
    ResourceQueryOptions,
    typeCache,
} from './lib/types.js';
import { skipToken, useQuery, useQueryClient, useSuspenseQuery } from '@tanstack/react-query';
import { getLinked, getLinksActive, withLinksActive } from './lib/linked.js';
import {
    hashQueryKey,
    isLoadedByHook,
    noopSelector,
    Queryable,
    skippedQueryOptions,
    skippedSuspenseQueryOptions,
    useLinkedQueryClient,
    withoutKeyHashing,
    withParams,
} from './lib/queryable.js';
import { Walk } from './lib/walk.js';

/**
 * Type-safe wrapper around "resources" (non-infinite) in TanstackQuery.
 *
 * Class is not exposed directly to avoid subclassing and constructor overloads.
 * See exported {@link resource} for public interface.
 *
 * @template TParams - user provided params to trigger a query
 * @template TData - return type of base `queryFn`
 * @template TPropagatedData - updated type after "propagate" calls. Impacts return values from various methods, but not the actual value provided/received from cache.
 * @template TQueryKey - type of TanstackQuery key computed that uniquely identifies resource + params
 */
class Resource<
    TParams,
    TData,
    TPropagatedData = TData,
    TQueryKey extends readonly unknown[] = readonly unknown[],
> extends Queryable<TParams, TQueryKey, TData> {
    /**
     * Used to access type parameters.
     *
     * __DO NOT USE__
     */
    declare public readonly [typeCache]?: {
        data: TData;
        params: TParams;
        key: TQueryKey;
        propagated: TPropagatedData;
    };

    readonly #queryFn: (
        options: QueryFunctionContextWithParams<TParams, never, TQueryKey>,
        queryClient?: QueryClient
    ) => Promise<TData> | TData;
    readonly #selectors:
        | readonly [...((x: unknown) => unknown)[], (x: any) => TPropagatedData]
        | [];
    readonly #useSelector = new WeakMap<
        QueryClient,
        WeakMap<(x: TPropagatedData) => unknown, (x: TData) => unknown>
    >();

    public constructor(
        ...options:
            | [Resource<TParams, TData, any, TQueryKey>, (x: any) => TPropagatedData]
            | [
                  {
                      key: TQueryKey | ((params: TParams) => TQueryKey);
                      queryFn: (
                          options: QueryFunctionContextWithParams<TParams, never, TQueryKey>,
                          queryClient?: QueryClient
                      ) => Promise<TData> | TData;
                  },
              ]
    ) {
        super(options[0]);
        if (options.length === 1) {
            const [{ queryFn }] = options;
            this.#queryFn = queryFn;
            this.#selectors = [];
        } else {
            const [parent, selector] = options;
            this.#queryFn = parent.#queryFn;
            this.#selectors = [...parent.#selectors, selector];
        }
    }

    /**
     * Returns `queryFn` to pass to TanstackQuery, *without* any propagation.
     *
     * @param params - user provided params to inject into callback
     * @returns main query function
     */
    public getQueryFn(
        params: TParams
    ): (options: QueryFunctionContext<TQueryKey>, queryClient?: QueryClient) => Promise<TData> {
        return async options => this.#queryFn(withParams(options, params));
    }

    /**
     * Object with type-safe properties to use resource's query.
     * Applies a `select` (which can be merged with user provided `select`) to propagate+link
     * downstream resources.
     *
     * Produces output that is safe to pass to `useQueries` (i.e. supports `skipToken`).
     * Can be merge output with additional options accepted by `useQueries`.
     *
     * If you do not need to support "disabling", this is interchangeable with {@link getUseSuspenseQueryOptions}.
     *
     * @param queryClient - instance of TanstackQuery QueryClient
     * @param params - user provided params to inject into callback
     * @param options - Additional user-provided `select` field to do additional transformations after propagation. Memoization is respected.
     * @returns options that can be provided to with TanstackQuery `useQuery` hooks
     */
    public getUseQueryOptions<TData2 = TPropagatedData>(
        queryClient: QueryClient,
        params: SkipToken | TParams,
        options: {
            select?: ((data: TPropagatedData) => TData2) | undefined;
        } = {}
    ): {
        queryKey: TQueryKey;
        queryFn:
            | SkipToken
            | ((
                  options: QueryFunctionContext<TQueryKey>,
                  queryClient?: QueryClient
              ) => Promise<TData>);
        select: (data: TData) => TData2;
    } {
        if (params === skipToken) {
            return {
                ...skippedQueryOptions,
            } satisfies Required<
                Pick<
                    UndefinedInitialDataOptions<TData, unknown, TData2, TQueryKey>,
                    OverriddenUseQueryFields
                >
            >;
        }
        return this.getUseSuspenseQueryOptions(queryClient, params, options) satisfies Required<
            Pick<
                UndefinedInitialDataOptions<TData, unknown, TData2, TQueryKey>,
                OverriddenUseQueryFields
            >
        >;
    }

    /**
     * Object with type-safe properties to use resource's query.
     * Applies a `select` (which can be merged with user provided `select`) to propagate+link
     * downstream resources.
     *
     * Produces output that is safe to pass to `useSuspenseQueries` (i.e. doesn't support `skipToken`).
     * Can be merge output with additional options accepted by `useSuspenseQueries`.
     *
     * @param queryClient - instance of TanstackQuery QueryClient
     * @param params - user provided params to inject into callback
     * @param options - Additional user-provided `select` field to do additional transformations after propagation. Memoization is respected.
     * @returns options that can be provided to with TanstackQuery `useQuery` hooks
     */
    public getUseSuspenseQueryOptions<TData2 = TPropagatedData>(
        queryClient: QueryClient,
        params: TParams,
        options: {
            select?: ((data: TPropagatedData) => TData2) | undefined;
        } = {}
    ): {
        queryKey: TQueryKey;
        queryFn: (
            options: QueryFunctionContext<TQueryKey>,
            queryClient?: QueryClient
        ) => Promise<TData>;
        select: (data: TData) => TData2;
    } {
        return {
            queryKey: this.getKey(params),
            queryFn: this.getQueryFn(params),
            select: this.#getSelector(queryClient, options.select),
        } satisfies Required<
            Pick<
                UseSuspenseQueryOptions<TData, unknown, TData2, TQueryKey>,
                OverriddenUseQueryFields
            >
        >;
    }

    /**
     * Load result from queryFn, through the cache like `queryClient.query`: fresh cached data is returned as-is,
     * otherwise the query is fetched.
     * Results are "propagated", which loads linked queries.
     *
     * @param queryClient - instance of TanstackQuery QueryClient
     * @param params - user provided params to inject into callback
     * @param options - Everything that you can pass to `queryClient.query` besides query fn + key, plus:
     *  - `select`: transforms the propagated result this call resolves with, without affecting the cache
     *  - `awaitLinks`: also wait for linked queries to load, and reject if any fail (unless the link sets `isolateErrors`).
     *    Otherwise they load in the background, and linked data that is already cached is refetched if stale.
     *    Pair with `staleTime: 'static'` to load everything a server-side render needs.
     * @returns result of queryFn + propagation (+ `select`)
     */
    public async query<TSelected = TPropagatedData>(
        queryClient: QueryClient,
        params: TParams,
        options: ResourceQueryOptions<TData, TPropagatedData, TSelected, TQueryKey> = {}
    ): Promise<TSelected> {
        const { awaitLinks = false, select, ...rest } = options;
        return this.#query(queryClient, params, rest, {
            awaitLinks,
            select,
            revalidateIfStale: !awaitLinks,
        });
    }

    /**
     * Load result from queryFn. Wraps TanstackQuery so results can and will be cached.
     * Results will be "propagated" to downstream queries.
     *
     * Triggers downstream propagation, but returns as soon as this set of data is available.
     *
     * @param queryClient - instance of TanstackQuery QueryClient
     * @param params - user provided params to inject into callback
     * @param options - Everything that you can pass to `queryClient.query` besides query fn + key
     * @returns result of queryFn + propagation
     * @deprecated Use {@link query} instead. Will be removed in the next major version.
     */
    public async fetchQuery(
        queryClient: QueryClient,
        params: TParams,
        options?: ResourceFetchOptions<TData, TQueryKey>
    ): Promise<TPropagatedData> {
        return this.query(queryClient, params, options);
    }

    /**
     * Triggers fetching + propagation of downstream fields, to load data for someone else to use.
     * Returns a promise that resolves once query resolves (not necessarily once downstream resources are resolved,
     * unless `awaitLinks` is set).
     *
     * Will never throw.
     *
     * @param queryClient - instance of TanstackQuery QueryClient
     * @param params - user provided params to inject into callback
     * @param options - Everything that you can pass to {@link query} besides `select`
     * @returns promise that this resource is available in cache (or failed internally, but promise still resolves)
     */
    public async prefetchQuery(
        queryClient: QueryClient,
        params: TParams,
        options?: Omit<
            ResourceQueryOptions<TData, TPropagatedData, TPropagatedData, TQueryKey>,
            'select'
        >
    ): Promise<Linked<TParams, TQueryKey, TData, this>> {
        try {
            await this.query(queryClient, params, options);
        } catch {
            // A prefetch never throws: the failure stays in the cache, for whoever reads the query
        }
        return getLinked<TParams, TQueryKey, TData, this>(this, params, queryClient);
    }

    /**
     * Load query data either from cache or query.
     * Will wait until all downstream queries are also fully loaded.
     *
     * Will propagate errors if any downstream methods fail to load (unless link's `isolateErrors` is set).
     *
     * This is the method to call server-side at top-level to ensure the component is ready to go.
     *
     * @param queryClient - instance of TanstackQuery QueryClient
     * @param params - user provided params to identify query
     * @param options - everything normally provideable to `queryClient.query` minus key + query,
     * plus `revalidateIfStale` to refetch stale cached data in the background
     * @returns stale data from cache or recent query data
     * @deprecated Use {@link query} with `{ staleTime: 'static', awaitLinks: true }` instead. Will be removed in the next major version.
     */
    public async ensureQueryData(
        queryClient: QueryClient,
        params: TParams,
        options: ResourceEnsureOptions<TData, TQueryKey> = {}
    ): Promise<TPropagatedData> {
        const { revalidateIfStale = false, ...rest } = options;
        if (revalidateIfStale) {
            this.#revalidate(
                queryClient,
                params,
                rest,
                hashQueryKey(queryClient, this.getKey(params))
            );
        }
        // Cached data is never stale, so it is returned as-is
        return this.#query(
            queryClient,
            params,
            { ...rest, staleTime: 'static' },
            { revalidateIfStale, awaitLinks: true }
        );
    }

    /**
     * Set data directly in cache. Note that data should match the result of original queryFn,
     * not any propagation.
     * See {@link populate} if you want to leave behind params that can be used to used to re-query data in future.
     *
     * @param queryClient - instance of TanstackQuery QueryClient
     * @param params - user provided params to identify query
     * @param updater - either direct data value, or callback (providing old value) to compute latest value
     * @param options - everything normally provideable to `setQueryData`
     * @returns Recently set data (if set)
     */
    public setQueryData(
        queryClient: QueryClient,
        params: TParams,
        updater: Updater<TData | undefined, TData | undefined>,
        options?: SetDataOptions
    ): TData | undefined {
        return queryClient.setQueryData<TData, TQueryKey, TData>(
            this.getKey(params),
            updater,
            options
        );
    }

    /**
     * Very light wrapper around {@link setQueryData}.
     *
     * Set data in cache, then return parameters than can be re-used in the future to fetch from cache.
     *
     * @param queryClient - instance of TanstackQuery QueryClient
     * @param params - user provided params to identify query
     * @param updater - either direct data value, or callback (providing old value) to compute latest value
     * @param options - everything normally provideable to `setQueryData`
     * @returns parameters to load value (or trigger fresh query) in future
     */
    public populate(
        queryClient: QueryClient,
        params: TParams,
        updater: Updater<TData | undefined, TData | undefined>,
        options?: SetDataOptions
    ): TParams {
        this.setQueryData(queryClient, params, updater, options);
        return params;
    }

    /**
     * ONLY CALL THIS FUNCTION DURING {@link propagate} (from either a `resource` *or* `infinite`)
     *
     * Triggers a prefetch of the relevant query, and returns a "Link" that can
     * be re-used in the future to load value directly from cache (still following Tanstack concepts of staleness).
     * See `usePrefetched...Query` hooks.
     *
     * Re-linking the same resource multiple times is safe (effectively the same as calling `prefetchQuery` multiple times, which will be deduped by the cache).
     * So is a cycle: a query that links back to one it was reached from doesn't propagate it again.
     *
     * @param params - user provided params to identify query
     * @param options - Everything that can be passed to regular `prefetch` call minus query + key and `initialData` (see {@link LinkOptions}), plus `isolateErrors`
     * @returns "link" to pass to preload hooks
     * @throws {Error} if called outside of {@link propagate}
     */
    public link(
        params: TParams,
        options: LinkOptions<ResourceEnsureOptions<TData, TQueryKey>> = {}
    ): Linked<TParams, TQueryKey, TData, this> {
        const linksActive = getLinksActive();
        if (!linksActive) {
            throw new Error('Cannot call `link()` outside of `propagate`');
        }
        const { client } = linksActive;
        const queryHash = hashQueryKey(client, this.getKey(params));
        if (!linksActive.isHook || isLoadedByHook(client, queryHash)) {
            this.#loadLink(params, options, linksActive, queryHash);
        }
        return getLinked<TParams, TQueryKey, TData, this>(this, params, client, queryHash);
    }

    /**
     * Used to trigger downstream fetching of queries. Should implement `link` calls during the callback.
     *
     * Links are not safe to call during the regular queryFn because they are not serializable
     * (and data in cache must be serializable for server-side).
     *
     * So propagation happens externally from the Tanstack cache to trigger downstream preloads.
     *
     * The result is the new type that will be returned by hooks and `fetch`, so ideally it should "extend"
     * the existing result.
     *
     * e.g.
     * ```
     * books.propagate(book => ({
     *     ...book,
     *     author: authors.link({ authorId: book.authorId })
     * }));
     * ```
     *
     * @param map - function mapping original query data to updated data with preloaded links
     * @returns Updated resource (with updated types!), which can be used in all places resource is normally used (and can even be re-propagated)
     */
    public propagate<TData2>(
        map: (source: TPropagatedData) => TData2
    ): Resource<TParams, TData, TData2, TQueryKey> {
        return new Resource(this, map);
    }

    /**
     * Load a linked query, and what it links to in turn unless the walk was there already.
     *
     * @param params - user provided params to identify query
     * @param options - what the caller of `link()` asked for
     * @param linksActive - context the link was made in
     * @param queryHash - hash of the query's key
     */
    #loadLink(
        params: TParams,
        options: LinkOptions<ResourceEnsureOptions<TData, TQueryKey>>,
        linksActive: LinksActive,
        queryHash: string
    ): void {
        const { client, walk, prefetches, isHook } = linksActive;
        const {
            isolateErrors,
            revalidateIfStale = linksActive.revalidateIfStale,
            ...rest
        } = options;
        const isIsolated = linksActive.isIsolated || isolateErrors === true;

        if (revalidateIfStale && walk.take('revalidate', this, queryHash)) {
            this.#revalidate(client, params, rest, queryHash);
        }
        const isPropagated =
            // Without links of its own
            this.#selectors.length === 0 ||
            !walk.take(isIsolated ? 'propagate-isolated' : 'propagate', this, queryHash);
        // Cached data is never stale, so it is returned as-is
        const load = this.#load(client, params, { ...rest, staleTime: 'static' }, queryHash);
        let promise: Promise<unknown> = isPropagated
            ? load
            : this.#propagateLoaded(load, {
                  client,
                  walk,
                  revalidateIfStale,
                  isIsolated,
                  isHook,
                  prefetches: prefetches && [],
              });
        if (isIsolated) {
            // eslint-disable-next-line unicorn/prefer-await -- Stored for the links to await later, so a failure must not reject them. Without anyone waiting, the error is seen in the linked query instead
            promise = promise.catch(() => {});
        }
        prefetches?.push(promise);
    }

    /**
     * Load through `queryClient.query`, then propagate.
     *
     * @param queryClient - instance of TanstackQuery QueryClient
     * @param params - user provided params to inject into callback
     * @param options - options for `queryClient.query` besides query fn + key
     * @param propagation - how to propagate
     * @param propagation.awaitLinks - wait for linked queries
     * @param propagation.revalidateIfStale - default for linked queries that are cached
     * @param propagation.select - user provided `select`
     * @returns result of queryFn + propagation (+ `select`)
     */
    async #query<T>(
        queryClient: QueryClient,
        params: TParams,
        options: ResourceFetchOptions<TData, TQueryKey>,
        {
            awaitLinks,
            revalidateIfStale,
            select,
        }: {
            awaitLinks: boolean;
            revalidateIfStale: boolean;
            select?: ((data: TPropagatedData) => T) | undefined;
        }
    ): Promise<T> {
        const queryHash = hashQueryKey(queryClient, this.getKey(params));
        return this.#propagateLoaded<T>(
            this.#load(queryClient, params, options, queryHash),
            {
                revalidateIfStale,
                client: queryClient,
                walk: Walk.from(this, queryHash),
                // Only collected when awaited, so links that aren't can't reject unhandled
                prefetches: awaitLinks ? [] : null,
                isIsolated: !awaitLinks,
                isHook: false,
            },
            select
        );
    }

    /**
     * Load through `queryClient.query`.
     *
     * @param queryClient - instance of TanstackQuery QueryClient
     * @param params - user provided params to inject into callback
     * @param options - options for `queryClient.query` besides query fn + key
     * @param queryHash - hash of the query's key, which TanStack then doesn't compute again
     * @returns result of queryFn
     */
    async #load(
        queryClient: QueryClient,
        params: TParams,
        options: ResourceFetchOptions<TData, TQueryKey>,
        queryHash: string
    ): Promise<TData> {
        return queryClient.query<TData, unknown, TData, TData, TQueryKey>({
            ...withoutKeyHashing(options),
            queryKey: this.getKey(params),
            queryHash,
            queryFn: this.getQueryFn(params),
        });
    }

    /**
     * Refetch cached data in the background if it is stale by the requested `staleTime`, without waiting for it.
     *
     * @param queryClient - instance of TanstackQuery QueryClient
     * @param params - user provided params to identify query
     * @param options - options for `queryClient.query` besides query fn + key
     * @param queryHash - hash of the query's key
     */
    #revalidate(
        queryClient: QueryClient,
        params: TParams,
        options: ResourceFetchOptions<TData, TQueryKey>,
        queryHash: string
    ): void {
        if (queryClient.getQueryCache().get(queryHash)?.state.data !== undefined) {
            // eslint-disable-next-line unicorn/prefer-await -- Refetches in the background, without waiting for it
            this.#load(queryClient, params, options, queryHash).catch(() => {});
        }
    }

    /**
     * Propagate once loaded, and wait for the links that makes if they are collected.
     *
     * @param load - query being loaded
     * @param links - context for links
     * @param select - user provided `select`
     * @returns result of queryFn + propagation (+ `select`)
     */
    async #propagateLoaded<T>(
        load: Promise<TData>,
        links: LinksActive,
        select?: (data: TPropagatedData) => T
    ): Promise<T> {
        const data = await load;
        const response = this.#createSelector<T>(() => links, select)(data);
        if (links.prefetches) {
            await Promise.all(links.prefetches);
        }
        return response;
    }

    #getMemoizedSelector(
        queryClient: QueryClient,
        selector: (x: TPropagatedData) => unknown
    ): ((x: TData) => unknown) | undefined {
        return this.#useSelector.get(queryClient)?.get(selector);
    }

    #setMemoizedSelector(
        queryClient: QueryClient,
        selector: (x: TPropagatedData) => unknown,
        memoized: (x: TData) => unknown
    ): void {
        let firstMap = this.#useSelector.get(queryClient);
        if (!firstMap) {
            firstMap = new WeakMap();
            this.#useSelector.set(queryClient, firstMap);
        }
        firstMap.set(selector, memoized);
    }

    /**
     * Combine user provided `select` with internal propagation selectors.
     *
     * @param getLinks - gives the context for links, once per run of the selector
     * @param rawSelect - user provided `select`
     * @returns selector that transforms query data all the way to user-specified data
     */
    #createSelector<T>(
        getLinks: () => LinksActive,
        rawSelect?: (source: TPropagatedData) => T
    ): (source: TData) => T {
        const select = rawSelect ?? (noopSelector as (source: TPropagatedData) => T);

        const selector = (source: TData): T => {
            const propagated = withLinksActive(getLinks(), () => {
                let value: unknown = source;
                for (const subSelector of this.#selectors) {
                    value = subSelector(value);
                }
                return value as TPropagatedData;
            });
            return select(propagated);
        };
        return selector;
    }

    /**
     * `#createSelector` for hooks, which never wait for links. Memoized per query client and user `select`, so hooks
     * get the same reference every render.
     *
     * @param queryClient - instance of TanstackQuery QueryClient
     * @param rawSelect - user provided `select`
     * @returns selector that transforms query data all the way to user-specified data
     */
    #getSelector<T>(
        queryClient: QueryClient,
        rawSelect?: (source: TPropagatedData) => T
    ): (source: TData) => T {
        const select = rawSelect ?? (noopSelector as (source: TPropagatedData) => T);

        const existing = this.#getMemoizedSelector(queryClient, select);
        if (existing) {
            return existing as (source: TData) => T;
        }

        const selector = this.#createSelector(
            () => ({
                client: queryClient,
                // The selector serves every query of this queryable, so it can't tell which one the walk starts from
                walk: new Walk(),
                prefetches: null,
                revalidateIfStale: false,
                isIsolated: true,
                isHook: true,
            }),
            select
        );
        this.#setMemoizedSelector(queryClient, select, selector);
        return selector;
    }
}
export type { Resource };

/**
 * Type-safe reference to react queries that are *not* "infinite".
 *
 * Ensures consistent usage of keys + queryFn, and provides convenience methods around
 * various QueryClient methods.
 *
 * Can be passed to "normalized" hooks for `useQuery`-like behavior.
 * Can also be "propagated" to other "linked" resources to trigger downstream loading from a single entrypoint.
 *
 * @param params - create resource based off key + queryFn
 * @returns resource instance
 */
export const resource = <
    TParams,
    TData,
    TQueryKey extends readonly unknown[] = readonly unknown[],
>(params: {
    /**
     * Either a query key literal, or function computing query key based off params (which will be provided at query time)
     */
    key: TQueryKey | ((params: TParams) => TQueryKey);
    /**
     * The core cached function that will load data. Will have access to `params`, as well as everything else provided by TanstackQuery.
     */
    queryFn: (
        options: QueryFunctionContextWithParams<TParams, never, TQueryKey>,
        queryClient?: QueryClient
    ) => Promise<TData> | TData;
}): Resource<TParams, TData, TData, TQueryKey> => new Resource(params);

/**
 * Type-safe wrapper around `useQuery`.
 *
 * If data is expected to have been prefetched already, see {@link useNormalizedPrefetchedQuery}.
 *
 * @param res - resource instance
 * @param params - parameters to compute key+queryFn. Can be provided manually, from a previous `populate`, or a `linked.getParams()`
 * @param options - Everything you usually provide to `useQuery`, minus key + query
 * @param queryClient - Instance of QueryClient to override value coming from context.
 * @returns See [useQuery](https://tanstack.com/query/latest/docs/framework/react/reference/useQuery)
 */
export const useNormalizedQuery = <
    TParams,
    TData,
    TPropagatedData,
    TQueryKey extends readonly unknown[],
    TSelectedData = TPropagatedData,
>(
    res: Resource<TParams, TData, TPropagatedData, TQueryKey>,
    params: SkipToken | TParams,
    {
        select,
        ...options
    }: ComputedOptions<
        UseQueryOptions<TData, unknown, TSelectedData, TQueryKey>,
        OverriddenUseQueryFields
    > & {
        select?: (data: TPropagatedData) => TSelectedData;
    } = {},
    queryClient?: QueryClient
): UseQueryResult<TSelectedData, unknown> => {
    const qc = useQueryClient(queryClient);
    return useQuery(
        {
            ...withoutKeyHashing(options),
            ...res.getUseQueryOptions(qc, params, { select }),
        },
        qc
    );
};

/**
 * Type-safe wrapper around `useQuery`, that enforces the query (and all the downstream dependencies)
 * are prefetched.
 *
 * Note that depending on how preloading is implemented (e.g. via {@link useNormalizedPrefetchQuery}) the query
 * may still be in flight.
 *
 * @param linked - prefetched reference to query
 * @param options - Everything you usually provide to `useQuery`, minus key + query
 * @returns See [useQuery](https://tanstack.com/query/latest/docs/framework/react/reference/useQuery)
 */
export const useNormalizedPrefetchedQuery = <
    TParams,
    TData,
    TPropagatedData,
    TQueryKey extends readonly unknown[],
    TSelectedData = TPropagatedData,
>(
    linked:
        | Linked<TParams, TQueryKey, TData, Resource<TParams, TData, TPropagatedData, TQueryKey>>
        | SkipToken
        | null
        | undefined,
    {
        select,
        ...options
    }: ComputedOptions<
        UseQueryOptions<TData, unknown, TSelectedData, TQueryKey>,
        OverriddenUseQueryFields
    > & {
        select?: (data: TPropagatedData) => TSelectedData;
    } = {}
): UseQueryResult<TSelectedData, unknown> => {
    const isDisabled = !linked || linked === skipToken;
    const client = useLinkedQueryClient(isDisabled ? null : linked.getQueryClient());
    return useQuery(
        isDisabled
            ? {
                  ...skippedQueryOptions,
              }
            : {
                  ...withoutKeyHashing(options),
                  ...linked
                      .getQueryable()
                      .getUseQueryOptions(linked.getQueryClient(), linked.getParams(), {
                          select,
                      }),
              },
        client
    );
};

/**
 * Type-safe wrapper around `useSuspenseQuery`.
 *
 * If data is expected to have been prefetched already, see {@link useNormalizedPrefetchedSuspenseQuery}.
 *
 * @param res - resource instance
 * @param params - parameters to compute key+queryFn. Can be provided manually, from a previous `populate`, or a `linked.getParams()`
 * @param options - Everything you usually provide to `useSuspenseQuery`, minus key + query
 * @param queryClient - Instance of QueryClient to override value coming from context.
 * @returns See [useSuspenseQuery](https://tanstack.com/query/latest/docs/framework/react/reference/useSuspenseQuery)
 */
export const useNormalizedSuspenseQuery = <
    TParams,
    TData,
    TPropagatedData,
    TQueryKey extends readonly unknown[],
    TSelectedData = TPropagatedData,
>(
    res: Resource<TParams, TData, TPropagatedData, TQueryKey>,
    params: TParams,
    {
        select,
        ...options
    }: ComputedOptions<
        UseSuspenseQueryOptions<TData, unknown, TSelectedData, TQueryKey>,
        OverriddenUseQueryFields
    > & {
        select?: (data: TPropagatedData) => TSelectedData;
    } = {},
    queryClient?: QueryClient
): UseSuspenseQueryResult<TSelectedData, unknown> => {
    const qc = useQueryClient(queryClient);
    return useSuspenseQuery(
        {
            ...withoutKeyHashing(options),
            ...res.getUseSuspenseQueryOptions(qc, params, { select }),
        },
        qc
    );
};

/**
 * Similar to {@link useNormalizedSuspenseQuery}.
 *
 * Re-introduces `skipToken`. If provided in lieu of params, entire result is null.
 * Useful when data *should* be loaded, but might not exist at all.
 * e.g. User's favorite book is loaded, or they don't have a favorite book to load.
 *
 * If data is expected to have been prefetched already, see {@link useNormalizedNullablePrefetchedSuspenseQuery}.
 *
 * @param res - resource instance
 * @param params - parameters to compute key+queryFn. Can be provided manually, from a previous `populate`, or a `linked.getParams()` OR `skipToken`
 * @param options - Everything you usually provide to `useSuspenseQuery`, minus key + query
 * @param queryClient - Instance of QueryClient to override value coming from context
 * @returns See [useSuspenseQuery](https://tanstack.com/query/latest/docs/framework/react/reference/useSuspenseQuery)
 */
export const useNormalizedNullableSuspenseQuery = <
    TParams,
    TData,
    TPropagatedData,
    TQueryKey extends readonly unknown[],
    TSelectedData = TPropagatedData,
>(
    res: Resource<TParams, TData, TPropagatedData, TQueryKey>,
    params: SkipToken | TParams,
    {
        select,
        ...options
    }: ComputedOptions<
        UseSuspenseQueryOptions<TData, unknown, TSelectedData, TQueryKey>,
        OverriddenUseQueryFields
    > & {
        select?: (data: TPropagatedData) => TSelectedData;
    } = {},
    queryClient?: QueryClient
): UseSuspenseQueryResult<TSelectedData, unknown> | null => {
    const qc = useQueryClient(queryClient);

    const isDisabled = params === skipToken;

    const result = useSuspenseQuery(
        isDisabled
            ? {
                  ...skippedSuspenseQueryOptions,
              }
            : {
                  ...withoutKeyHashing(options),
                  ...res.getUseSuspenseQueryOptions(qc, params, {
                      select,
                  }),
              },
        qc
    );
    return isDisabled ? null : result;
};

/**
 * Type-safe wrapper around `useSuspenseQuery`, that enforces the query (and all the downstream dependencies)
 * are prefetched.
 *
 * Note that depending on how preloading is implemented (e.g. via {@link useNormalizedPrefetchQuery}) the query
 * may still be in flight, meaning this component would suspend.
 *
 * @param linked - prefetched reference to query
 * @param options - Everything you usually provide to `useSuspenseQuery`, minus key + query
 * @returns See [useSuspenseQuery](https://tanstack.com/query/latest/docs/framework/react/reference/useSuspenseQuery)
 */
export const useNormalizedPrefetchedSuspenseQuery = <
    TParams,
    TData,
    TPropagatedData,
    TQueryKey extends readonly unknown[],
    TSelectedData = TPropagatedData,
>(
    linked: Linked<TParams, TQueryKey, TData, Resource<TParams, TData, TPropagatedData, TQueryKey>>,
    {
        select,
        ...options
    }: ComputedOptions<
        UseSuspenseQueryOptions<TData, unknown, TSelectedData, TQueryKey>,
        OverriddenUseQueryFields
    > & {
        select?: (data: TPropagatedData) => TSelectedData;
    } = {}
): UseSuspenseQueryResult<TSelectedData, unknown> =>
    useSuspenseQuery(
        {
            ...withoutKeyHashing(options),
            ...linked
                .getQueryable()
                .getUseSuspenseQueryOptions(linked.getQueryClient(), linked.getParams(), {
                    select,
                }),
        },
        linked.getQueryClient()
    );

/**
 * Similar to {@link useNormalizedPrefetchedSuspenseQuery}.
 *
 * Re-introduces `skipToken`. If provided in lieu of resource, entire result is null.
 * Useful when data *should* be loaded, but might not exist at all.
 *
 * @param linked - prefetched reference to query OR undefined/null OR skipToken
 * @param options - Everything you usually provide to `useSuspenseQuery`, minus key + query
 * @returns See [useSuspenseQuery](https://tanstack.com/query/latest/docs/framework/react/reference/useSuspenseQuery)
 */
export const useNormalizedNullablePrefetchedSuspenseQuery = <
    TParams,
    TData,
    TPropagatedData,
    TQueryKey extends readonly unknown[],
    TSelectedData = TPropagatedData,
>(
    linked:
        | Linked<TParams, TQueryKey, TData, Resource<TParams, TData, TPropagatedData, TQueryKey>>
        | SkipToken
        | null
        | undefined,
    {
        select,
        ...options
    }: ComputedOptions<
        UseSuspenseQueryOptions<TData, unknown, TSelectedData, TQueryKey>,
        OverriddenUseQueryFields
    > & {
        select?: (data: TPropagatedData) => TSelectedData;
    } = {}
): UseSuspenseQueryResult<TSelectedData, unknown> | null => {
    const isDisabled = !linked || linked === skipToken;
    const client = useLinkedQueryClient(isDisabled ? null : linked.getQueryClient());

    const result = useSuspenseQuery(
        isDisabled
            ? {
                  ...skippedSuspenseQueryOptions,
              }
            : {
                  ...withoutKeyHashing(options),
                  ...linked
                      .getQueryable()
                      .getUseSuspenseQueryOptions(linked.getQueryClient(), linked.getParams(), {
                          select,
                      }),
              },
        client
    );

    return isDisabled ? null : result;
};

/**
 * Type-safe implementation of [usePrefetchQuery](https://tanstack.com/query/latest/docs/framework/react/reference/usePrefetchQuery).
 *
 * @param res - resource instance
 * @param params - parameters to compute key+queryFn. Can be provided manually, from a previous `populate`, or a `linked.getParams()`
 * @param options - Everything you usually provide to `prefetchQuery`, minus key + query
 * @param queryClient - Instance of QueryClient to override value coming from context.
 * @returns A linked query that can be passed to `useNormalizePrefetched...` hooks.
 */
export const useNormalizedPrefetchQuery = <
    TParams,
    TData,
    TPropagatedData,
    TQueryKey extends readonly unknown[],
>(
    res: Resource<TParams, TData, TPropagatedData, TQueryKey>,
    params: TParams,
    options?: ResourceFetchOptions<TData, TQueryKey>,
    queryClient?: QueryClient
): Linked<TParams, TQueryKey, TData, Resource<TParams, TData, TPropagatedData, TQueryKey>> => {
    const qc = useQueryClient(queryClient);

    // Mirrors Tanstack implementation. Only loads initial time, does not "refresh".
    if (!res.getQueryState(qc, params)) {
        void res.prefetchQuery(qc, params, options);
    }
    return getLinked(res, params, qc);
};
