import type {
    GetNextPageParamFunction,
    GetPreviousPageParamFunction,
    InfiniteData,
    InfiniteQueryExecuteOptions,
    QueryClient,
    QueryFunctionContext,
    SetDataOptions,
    SkipToken,
    UndefinedInitialDataInfiniteOptions,
    Updater,
    UseInfiniteQueryOptions,
    UseInfiniteQueryResult,
    UseSuspenseInfiniteQueryOptions,
    UseSuspenseInfiniteQueryResult,
} from '@tanstack/react-query';
import type { Linked } from './lib/linked.js';
import type {
    ComputedOptions,
    InfiniteEnsureOptions,
    InfiniteFetchOptions,
    InfiniteQueryOptions,
    InfiniteSet,
    LinkOptions,
    LinksActive,
    OverriddenUseInfiniteQueryFields,
    QueryFunctionContextWithParams,
    typeCache,
} from './lib/types.js';
import {
    skipToken,
    useInfiniteQuery,
    useQueryClient,
    useSuspenseInfiniteQuery,
} from '@tanstack/react-query';
import { getLinked, getLinksActive, withLinksActive } from './lib/linked.js';
import {
    hashQueryKey,
    isLoadedByHook,
    noopSelector,
    Queryable,
    skippedPageParams,
    skippedQueryOptions,
    skippedSuspenseQueryOptions,
    undefinedSelector,
    useLinkedQueryClient,
    withoutKeyHashing,
    withParams,
} from './lib/queryable.js';
import { Walk } from './lib/walk.js';

/**
 * Type-safe wrapper around "infinite" (paginateable) queries in TanstackQuery.
 *
 * Class is not exposed directly to avoid subclassing and constructor overloads.
 * See exported {@link infinite} for public interface.
 *
 * @template TParams - user provided params to trigger a query
 * @template TPageParam - user provided + computed pagination keys
 * @template TData - return type of base `queryFn`
 * @template TPropagatedData - updated type after "propagate" calls. Impacts return values from various methods, but not the actual value provided/received from cache.
 * @template TQueryKey - type of TanstackQuery key computed that uniquely identifies resource + params
 */
class Infinite<
    TParams,
    TPageParam,
    TData,
    TPropagatedData = TData,
    TQueryKey extends readonly unknown[] = readonly unknown[],
> extends Queryable<TParams, TQueryKey, InfiniteData<TData, TPageParam>> {
    /**
     * Used to access type parameters.
     *
     * __DO NOT USE__
     */
    declare public readonly [typeCache]?: {
        data: InfiniteData<TData, TPageParam>;
        params: TParams;
        key: TQueryKey;
        propagated: TPropagatedData;
    };

    readonly #getInitialPageParam: (params: TParams) => TPageParam;
    readonly #getNextPageParam: (params: {
        params: TParams;
        lastPage: TData;
        allPages: TData[];
        lastPageParam: TPageParam;
        allPageParams: TPageParam[];
    }) => TPageParam | null | undefined;
    readonly #getPreviousPageParam:
        | ((params: {
              params: TParams;
              firstPage: TData;
              allPages: TData[];
              firstPageParam: TPageParam;
              allPageParams: TPageParam[];
          }) => TPageParam | null | undefined)
        | null;
    readonly #queryFn: (
        options: QueryFunctionContextWithParams<TParams, TPageParam, TQueryKey>,
        queryClient?: QueryClient
    ) => Promise<TData> | TData;
    readonly #selectors:
        | readonly [
              ...((x: InfiniteSet<unknown, unknown>) => unknown)[],
              (x: InfiniteSet<unknown, unknown>) => TPropagatedData,
          ]
        | [];
    readonly #useSelector = new WeakMap<
        QueryClient,
        WeakMap<
            (x: InfiniteData<TPropagatedData, TPageParam>) => unknown,
            (data: InfiniteData<TData, TPageParam>) => unknown
        >
    >();

    public constructor(
        ...options:
            | [Infinite<TParams, TPageParam, TData, any, TQueryKey>, (x: any) => TPropagatedData]
            | [
                  {
                      key: TQueryKey | ((params: TParams) => TQueryKey);
                      getInitialPageParam: TPageParam | ((params: TParams) => TPageParam);
                      getNextPageParam: (params: {
                          lastPage: TData;
                          allPages: TData[];
                          lastPageParam: TPageParam;
                          allPageParams: TPageParam[];
                      }) => TPageParam | null | undefined;
                      getPreviousPageParam?:
                          | ((params: {
                                firstPage: TData;
                                allPages: TData[];
                                firstPageParam: TPageParam;
                                allPageParams: TPageParam[];
                            }) => TPageParam | null | undefined)
                          | null
                          | undefined;
                      queryFn: (
                          options: QueryFunctionContextWithParams<TParams, TPageParam, TQueryKey>,
                          queryClient?: QueryClient
                      ) => Promise<TData> | TData;
                  },
              ]
    ) {
        super(options[0]);
        if (options.length === 1) {
            const [
                { getInitialPageParam, getNextPageParam, getPreviousPageParam = null, queryFn },
            ] = options;
            this.#getInitialPageParam =
                typeof getInitialPageParam === 'function'
                    ? (getInitialPageParam as (params: TParams) => TPageParam)
                    : () => getInitialPageParam;
            this.#getNextPageParam = getNextPageParam;
            this.#getPreviousPageParam = getPreviousPageParam;
            this.#queryFn = queryFn;
            this.#selectors = [];
        } else {
            const [parent, selector] = options;
            this.#getInitialPageParam = parent.#getInitialPageParam;
            this.#getNextPageParam = parent.#getNextPageParam;
            this.#getPreviousPageParam = parent.#getPreviousPageParam;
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
    ): (
        options: QueryFunctionContext<TQueryKey, TPageParam>,
        queryClient?: QueryClient
    ) => Promise<TData> {
        return async options => this.#queryFn(withParams(options, params));
    }

    /**
     * Returns `initialPageParam` to pass to TanstackQuery.
     *
     * @param params - user provided params
     * @returns query result
     */
    public getInitialPageParam(params: TParams): TPageParam {
        return this.#getInitialPageParam(params);
    }

    /**
     * Returns `getNextPageParam` to pass to TanstackQuery.
     *
     * @param params - user provided params
     * @returns "next page param" callback
     */
    public getGetNextPageParam(params: TParams): GetNextPageParamFunction<TPageParam, TData> {
        return (lastPage, allPages, lastPageParam, allPageParams) =>
            this.#getNextPageParam({
                params,
                lastPage,
                allPages,
                lastPageParam,
                allPageParams,
            });
    }

    /**
     * Returns `getPreviousPageParam` to pass to TanstackQuery.
     *
     * Defaults to an undefined-returning function (which indicaties no "previous" pages are available).
     *
     * @param params - user provided params
     * @returns "previous page param" callback
     */
    public getGetPreviousPageParam(
        params: TParams
    ): GetPreviousPageParamFunction<TPageParam, TData> {
        if (this.#getPreviousPageParam) {
            const getPreviousPageParam = this.#getPreviousPageParam.bind(this);
            return (firstPage, allPages, firstPageParam, allPageParams) =>
                getPreviousPageParam({
                    params,
                    firstPage,
                    allPages,
                    firstPageParam,
                    allPageParams,
                });
        }
        return undefinedSelector;
    }

    /**
     * Object with type-safe properties to use infinite's query.
     * Applies a `select` (which can be merged with user provided `select`) to propagate+link
     * downstream resources.
     *
     * Produces output that is safe to pass to `useInfiniteQuery` (i.e. supports `skipToken`).
     * Can be merge output with additional options accepted by `useInfiniteQuery`.
     *
     * If you do not need to support "disabling", this is interchangeable with {@link getUseSuspenseInfiniteQueryOptions}.
     *
     * Due to lack of a `useInfiniteQueries` API, end users should rarely need this method
     * instead of provided hooks.
     *
     * @param queryClient - instance of TanstackQuery QueryClient
     * @param params - user provided params to inject into callback
     * @param options - Additional user-provided `select` field to do additional transformations after propagation. Memoization is respected.
     * @returns options that can be provided to TanstackQuery `useInfiniteQuery` hooks
     */
    public getUseInfiniteQueryOptions<TData2 = InfiniteData<TPropagatedData, TPageParam>>(
        queryClient: QueryClient,
        params: SkipToken | TParams,
        options: {
            select?: ((data: InfiniteData<TPropagatedData, TPageParam>) => TData2) | undefined;
        } = {}
    ): {
        queryKey: TQueryKey;
        queryFn:
            | SkipToken
            | ((
                  options: QueryFunctionContext<TQueryKey, TPageParam>,
                  queryClient?: QueryClient
              ) => Promise<TData>);
        select: (data: InfiniteData<TData, TPageParam>) => TData2;
        initialPageParam: TPageParam;
        getNextPageParam: GetNextPageParamFunction<TPageParam, TData>;
        getPreviousPageParam: GetPreviousPageParamFunction<TPageParam, TData>;
    } {
        if (params === skipToken) {
            return {
                ...skippedQueryOptions,
                ...skippedPageParams,
            } satisfies Required<
                Pick<
                    UndefinedInitialDataInfiniteOptions<
                        TData,
                        unknown,
                        TData2,
                        TQueryKey,
                        TPageParam
                    >,
                    OverriddenUseInfiniteQueryFields
                >
            >;
        }
        return this.getUseSuspenseInfiniteQueryOptions(queryClient, params, options);
    }

    /**
     * Object with type-safe properties to use infinite's query.
     * Applies a `select` (which can be merged with user provided `select`) to propagate+link
     * downstream resources.
     *
     * Produces output that is safe to pass to `useSuspenseInfiniteQuery` (i.e. does not support `skipToken`).
     * Can be merge output with additional options accepted by `useSuspenseInfiniteQuery`.
     *
     * Due to lack of a `useSuspenseInfiniteQueries` API, end users should rarely need this method
     * instead of provided hooks.
     *
     * @param queryClient - instance of TanstackQuery QueryClient
     * @param params - user provided params to inject into callback
     * @param options - Additional user-provided `select` field to do additional transformations after propagation. Memoization is respected.
     * @returns options that can be provided to TanstackQuery `useInfiniteQuery` hooks
     */
    public getUseSuspenseInfiniteQueryOptions<TData2 = InfiniteData<TPropagatedData, TPageParam>>(
        queryClient: QueryClient,
        params: TParams,
        options: {
            select?: ((data: InfiniteData<TPropagatedData, TPageParam>) => TData2) | undefined;
        } = {}
    ): {
        queryKey: TQueryKey;
        queryFn: (
            options: QueryFunctionContext<TQueryKey, TPageParam>,
            queryClient?: QueryClient
        ) => Promise<TData>;
        select: (data: InfiniteData<TData, TPageParam>) => TData2;
        initialPageParam: TPageParam;
        getNextPageParam: GetNextPageParamFunction<TPageParam, TData>;
        getPreviousPageParam: GetPreviousPageParamFunction<TPageParam, TData>;
    } {
        return {
            queryKey: this.getKey(params),
            queryFn: this.getQueryFn(params),
            initialPageParam: this.getInitialPageParam(params),
            getPreviousPageParam: this.getGetPreviousPageParam(params),
            getNextPageParam: this.getGetNextPageParam(params),
            select: this.#getSelector(queryClient, options.select),
        } satisfies Required<
            Pick<
                UseSuspenseInfiniteQueryOptions<TData, unknown, TData2, TQueryKey, TPageParam>,
                OverriddenUseInfiniteQueryFields
            >
        >;
    }

    /**
     * Load result from queryFn, through the cache like `queryClient.infiniteQuery`: fresh cached data is returned as-is,
     * otherwise the query is fetched.
     * Results are "propagated", which loads linked queries.
     *
     * @param queryClient - instance of TanstackQuery QueryClient
     * @param params - user provided params to inject into callback
     * @param options - Everything that you can pass to `queryClient.infiniteQuery` besides query fn + key + page params, plus:
     *  - `select`: transforms the propagated result this call resolves with, without affecting the cache
     *  - `awaitLinks`: also wait for linked queries to load, and reject if any fail (unless the link sets `isolateErrors`).
     *    Otherwise they load in the background, and linked data that is already cached is refetched if stale.
     *    Pair with `staleTime: 'static'` to load everything a server-side render needs.
     * @returns result of queryFn + propagation (+ `select`)
     */
    public async infiniteQuery<TSelected = InfiniteData<TPropagatedData, TPageParam>>(
        queryClient: QueryClient,
        params: TParams,
        options: InfiniteQueryOptions<TData, TPropagatedData, TSelected, TQueryKey, TPageParam> = {}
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
     * @param options - Everything that you can pass to `queryClient.infiniteQuery` besides query fn + key + page params
     * @returns result of queryFn + propagation
     * @deprecated Use {@link infiniteQuery} instead. Will be removed in the next major version.
     */
    public async fetchInfiniteQuery(
        queryClient: QueryClient,
        params: TParams,
        options?: InfiniteFetchOptions<TData, TQueryKey, TPageParam>
    ): Promise<InfiniteData<TPropagatedData, TPageParam>> {
        return this.infiniteQuery(queryClient, params, options);
    }

    /**
     * Triggers fetching (if not already cached) + propagation of downstream fields, to load data for someone else to use.
     * Returns a promise that resolves once query resolves (not necessarily once downstream resources are resolved,
     * unless `awaitLinks` is set).
     *
     * Will never throw.
     *
     * @param queryClient - instance of TanstackQuery QueryClient
     * @param params - user provided params to inject into callback
     * @param options - Everything that you can pass to {@link infiniteQuery} besides `select`
     * @returns promise that this resource is available in cache (or failed internally, but promise still resolves)
     */
    public async prefetchInfiniteQuery(
        queryClient: QueryClient,
        params: TParams,
        options?: Omit<
            InfiniteQueryOptions<
                TData,
                TPropagatedData,
                InfiniteData<TPropagatedData, TPageParam>,
                TQueryKey,
                TPageParam
            >,
            'select'
        >
    ): Promise<Linked<TParams, TQueryKey, InfiniteData<TData, TPageParam>, this>> {
        try {
            await this.infiniteQuery(queryClient, params, options);
        } catch {
            // A prefetch never throws: the failure stays in the cache, for whoever reads the query
        }
        return getLinked<TParams, TQueryKey, InfiniteData<TData, TPageParam>, this>(
            this,
            params,
            queryClient
        );
    }

    /**
     * Consistency alias for {@link Queryable#getQueryData}.
     *
     * @override
     */
    public getInfiniteQueryData(
        queryClient: QueryClient,
        params: TParams
    ): InfiniteData<TData, TPageParam> | undefined {
        return this.getQueryData(queryClient, params);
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
     * @param options - everything normally provideable to `queryClient.infiniteQuery` minus key + query + page params,
     * plus `revalidateIfStale` to refetch stale cached data in the background
     * @returns stale data from cache or recent query data
     * @deprecated Use {@link infiniteQuery} with `{ staleTime: 'static', awaitLinks: true }` instead. Will be removed in the next major version.
     */
    public async ensureInfiniteQueryData(
        queryClient: QueryClient,
        params: TParams,
        options: InfiniteEnsureOptions<TData, TQueryKey, TPageParam> = {}
    ): Promise<InfiniteData<TPropagatedData, TPageParam>> {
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
     * See `populate` if you want to leave behind params that can be used to used to re-query data in future.
     *
     * @param queryClient - instance of TanstackQuery QueryClient
     * @param params - user provided params to identify query
     * @param updater - either direct data value, or callback (providing old value) to compute latest value
     * @param options - everything normally provideable to `setQueryData`
     * @returns Recently set data (if set)
     */
    public setInfiniteQueryData(
        queryClient: QueryClient,
        params: TParams,
        updater: Updater<
            InfiniteData<TData, TPageParam> | undefined,
            InfiniteData<TData, TPageParam> | undefined
        >,
        options?: SetDataOptions
    ): InfiniteData<TData, TPageParam> | undefined {
        return queryClient.setQueryData<
            InfiniteData<TData, TPageParam>,
            TQueryKey,
            InfiniteData<TData, TPageParam>
        >(this.getKey(params), updater, options);
    }

    /**
     * Very light wrapper around `setInfiniteQueryData`.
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
        updater: Updater<
            InfiniteData<TData, TPageParam> | undefined,
            InfiniteData<TData, TPageParam> | undefined
        >,
        options?: SetDataOptions
    ): TParams {
        this.setInfiniteQueryData(queryClient, params, updater, options);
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
     * @throws {Error} if called outside of `propagate`
     */
    public link(
        params: TParams,
        options: LinkOptions<InfiniteEnsureOptions<TData, TQueryKey, TPageParam>> = {}
    ): Linked<TParams, TQueryKey, InfiniteData<TData, TPageParam>, this> {
        const linksActive = getLinksActive();
        if (!linksActive) {
            throw new Error('Cannot call `link()` outside of `propagate`');
        }
        const { client } = linksActive;
        const queryHash = hashQueryKey(client, this.getKey(params));
        if (!linksActive.isHook || isLoadedByHook(client, queryHash)) {
            this.#loadLink(params, options, linksActive, queryHash);
        }
        return getLinked<TParams, TQueryKey, InfiniteData<TData, TPageParam>, this>(
            this,
            params,
            client,
            queryHash
        );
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
     * Callback is called *per* page+param. This is because:
     * 1. Pages of resources shouldn't depend on other pages
     * 2. Constructing a "batched GET" query from *all* pages would result in a cache bust every time a new page came through.
     *
     * e.g.
     * ```
     * books.propagate(({ page }) => page.map(book => ({
     *     ...book,
     *     author: authors.link({ authorId: book.authorId })
     * })));
     * ```
     *
     * @param map - function mapping original query data to updated data with preloaded links
     * @returns Updated resource (with updated types!), which can be used in all places resource is normally used (and can even be re-propagated)
     */
    public propagate<TData2>(
        map: (source: InfiniteSet<TPropagatedData, TPageParam>) => TData2
    ): Infinite<TParams, TPageParam, TData, TData2, TQueryKey> {
        return new Infinite<TParams, TPageParam, TData, TData2, TQueryKey>(this, map);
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
        options: LinkOptions<InfiniteEnsureOptions<TData, TQueryKey, TPageParam>>,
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
     * Load through `queryClient.infiniteQuery`, then propagate.
     *
     * @param queryClient - instance of TanstackQuery QueryClient
     * @param params - user provided params to inject into callback
     * @param options - options for `queryClient.infiniteQuery` besides query fn + key + page params
     * @param propagation - how to propagate
     * @param propagation.awaitLinks - wait for linked queries
     * @param propagation.revalidateIfStale - default for linked queries that are cached
     * @param propagation.select - user provided `select`
     * @returns result of queryFn + propagation (+ `select`)
     */
    async #query<T>(
        queryClient: QueryClient,
        params: TParams,
        options: InfiniteFetchOptions<TData, TQueryKey, TPageParam>,
        {
            awaitLinks,
            revalidateIfStale,
            select,
        }: {
            awaitLinks: boolean;
            revalidateIfStale: boolean;
            select?: ((data: InfiniteData<TPropagatedData, TPageParam>) => T) | undefined;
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
     * Load through `queryClient.infiniteQuery`.
     *
     * @param queryClient - instance of TanstackQuery QueryClient
     * @param params - user provided params to inject into callback
     * @param options - options for `queryClient.infiniteQuery` besides query fn + key + page params
     * @param queryHash - hash of the query's key, which TanStack then doesn't compute again
     * @returns result of queryFn
     */
    async #load(
        queryClient: QueryClient,
        params: TParams,
        options: InfiniteFetchOptions<TData, TQueryKey, TPageParam>,
        queryHash: string
    ): Promise<InfiniteData<TData, TPageParam>> {
        return queryClient.infiniteQuery<
            TData,
            unknown,
            InfiniteData<TData, TPageParam>,
            TQueryKey,
            TPageParam
        >(this.#getQueryOptions(params, options, queryHash));
    }

    /**
     * Refetch cached data in the background if it is stale by the requested `staleTime`, without waiting for it.
     *
     * @param queryClient - instance of TanstackQuery QueryClient
     * @param params - user provided params to identify query
     * @param options - options for `queryClient.infiniteQuery` besides query fn + key + page params
     * @param queryHash - hash of the query's key
     */
    #revalidate(
        queryClient: QueryClient,
        params: TParams,
        options: InfiniteFetchOptions<TData, TQueryKey, TPageParam>,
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
        load: Promise<InfiniteData<TData, TPageParam>>,
        links: LinksActive,
        select?: (data: InfiniteData<TPropagatedData, TPageParam>) => T
    ): Promise<T> {
        const data = await load;
        const response = this.#createSelector<T>(() => links, select)(data);
        if (links.prefetches) {
            await Promise.all(links.prefetches);
        }
        return response;
    }

    #getQueryOptions(
        params: TParams,
        options: InfiniteFetchOptions<TData, TQueryKey, TPageParam>,
        queryHash: string
    ): InfiniteQueryExecuteOptions<
        TData,
        unknown,
        InfiniteData<TData, TPageParam>,
        TQueryKey,
        TPageParam
    > {
        return {
            ...withoutKeyHashing(options),
            getNextPageParam: this.getGetNextPageParam(params),
            initialPageParam: this.getInitialPageParam(params),
            queryFn: this.getQueryFn(params),
            queryKey: this.getKey(params),
            queryHash,
        };
    }

    #getMemoizedSelector(
        queryClient: QueryClient,
        selector: (x: InfiniteData<TPropagatedData, TPageParam>) => unknown
    ): ((x: InfiniteData<TData, TPageParam>) => unknown) | undefined {
        return this.#useSelector.get(queryClient)?.get(selector);
    }

    #setMemoizedSelector(
        queryClient: QueryClient,
        selector: (x: InfiniteData<TPropagatedData, TPageParam>) => unknown,
        memoized: (x: InfiniteData<TData, TPageParam>) => unknown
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
        rawSelect?: (source: InfiniteData<TPropagatedData, TPageParam>) => T
    ): (data: InfiniteData<TData, TPageParam>) => T {
        const select =
            rawSelect ?? (noopSelector as (source: InfiniteData<TPropagatedData, TPageParam>) => T);

        const selector = (source: InfiniteData<TData, TPageParam>): T => {
            const pages = withLinksActive(getLinks(), () =>
                source.pageParams.map((pageParam, i) => {
                    let value: unknown = source.pages[i];
                    for (const subSelector of this.#selectors) {
                        value = subSelector({ page: value, pageParam });
                    }
                    return value as TPropagatedData;
                })
            );
            return select({
                pages,
                pageParams: source.pageParams,
            });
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
        rawSelect?: (source: InfiniteData<TPropagatedData, TPageParam>) => T
    ): (data: InfiniteData<TData, TPageParam>) => T {
        const select =
            rawSelect ?? (noopSelector as (source: InfiniteData<TPropagatedData, TPageParam>) => T);

        const existing = this.#getMemoizedSelector(queryClient, select);
        if (existing) {
            return existing as (data: InfiniteData<TData, TPageParam>) => T;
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

export type { Infinite };

/**
 * Type-safe reference to react queries that are "infinite" (paginated).
 *
 * Ensures consistent usage of keys + queryFn + page params, and provides convenience methods around
 * various QueryClient methods.
 *
 * Can be passed to "normalized" hooks for `useQuery`-like behavior.
 * Can also be "propagated" to other "linked" resources to trigger downstream loading from a single entrypoint.
 *
 * @param params - create resource based off key + queryFn
 * @returns resource instance
 */
export const infinite = <
    TParams,
    TData,
    TPageParam,
    TQueryKey extends readonly unknown[] = readonly unknown[],
>(params: {
    key: TQueryKey | ((params: TParams) => TQueryKey);
    getInitialPageParam: TPageParam | ((params: TParams) => TPageParam);
    getNextPageParam: (params: {
        lastPage: TData;
        allPages: TData[];
        lastPageParam: TPageParam;
        allPageParams: TPageParam[];
    }) => TPageParam | null | undefined;
    getPreviousPageParam?:
        | ((params: {
              firstPage: TData;
              allPages: TData[];
              firstPageParam: TPageParam;
              allPageParams: TPageParam[];
          }) => TPageParam | null | undefined)
        | null
        | undefined;
    queryFn: (
        options: QueryFunctionContextWithParams<TParams, TPageParam, TQueryKey>,
        queryClient?: QueryClient
    ) => Promise<TData> | TData;
}): Infinite<TParams, TPageParam, TData, TData, TQueryKey> => new Infinite(params);

/**
 * Type-safe wrapper around `useInfiniteQuery`.
 *
 * If data is expected to have been prefetched already, see {@link useNormalizedPrefetchedInfiniteQuery}.
 *
 * @param inf - infinite instance
 * @param params - parameters to compute key+queryFn+pageParams. Can be provided manually, from a previous `populate`, or a `linked.getParams()`
 * @param options - Everything you usually provide to `useInfiniteQuery`, minus key + query + page params
 * @param queryClient - Instance of QueryClient to override value coming from context.
 * @returns See [useInfiniteQuery](https://tanstack.com/query/latest/docs/framework/react/reference/useInfiniteQuery)
 */
export const useNormalizedInfiniteQuery = <
    TParams,
    TPageParam,
    TData,
    TPropagatedData,
    TQueryKey extends readonly unknown[],
    TSelectedData = InfiniteData<TPropagatedData, TPageParam>,
>(
    inf: Infinite<TParams, TPageParam, TData, TPropagatedData, TQueryKey>,
    params: SkipToken | TParams,
    {
        select,
        ...options
    }: ComputedOptions<
        UseInfiniteQueryOptions<TData, unknown, TSelectedData, TQueryKey, TPageParam>,
        OverriddenUseInfiniteQueryFields
    > & {
        select?: (data: InfiniteData<TPropagatedData, TPageParam>) => TSelectedData;
    } = {},
    queryClient?: QueryClient
): UseInfiniteQueryResult<TSelectedData, unknown> => {
    const qc = useQueryClient(queryClient);
    return useInfiniteQuery(
        {
            ...withoutKeyHashing(options),
            ...inf.getUseInfiniteQueryOptions(qc, params, { select }),
        },
        qc
    );
};

/**
 * Type-safe wrapper around `useInfiniteQuery`, that enforces the query (and all the downstream dependencies)
 * are prefetched.
 *
 * Note that depending on how preloading is implemented (e.g. via {@link useNormalizedPrefetchInfiniteQuery}) the query
 * may still be in flight.
 *
 * @param linked - prefetched reference to query
 * @param options - Everything you usually provide to `useInfiniteQuery`, minus key + query + page params
 * @returns See [useInfiniteQuery](https://tanstack.com/query/latest/docs/framework/react/reference/useInfiniteQuery)
 */
export const useNormalizedPrefetchedInfiniteQuery = <
    TParams,
    TPageParam,
    TData,
    TPropagatedData,
    TQueryKey extends readonly unknown[],
    TSelectedData = InfiniteData<TPropagatedData, TPageParam>,
>(
    linked:
        | Linked<
              TParams,
              TQueryKey,
              InfiniteData<TData, TPageParam>,
              Infinite<TParams, TPageParam, TData, TPropagatedData, TQueryKey>
          >
        | SkipToken
        | null
        | undefined,
    {
        select,
        ...options
    }: ComputedOptions<
        UseInfiniteQueryOptions<TData, unknown, TSelectedData, TQueryKey, TPageParam>,
        OverriddenUseInfiniteQueryFields
    > & {
        select?: (data: InfiniteData<TPropagatedData, TPageParam>) => TSelectedData;
    } = {}
): UseInfiniteQueryResult<TSelectedData, unknown> => {
    const isDisabled = !linked || linked === skipToken;
    const client = useLinkedQueryClient(isDisabled ? null : linked.getQueryClient());

    return useInfiniteQuery(
        isDisabled
            ? {
                  ...skippedQueryOptions,
                  ...skippedPageParams,
              }
            : {
                  ...withoutKeyHashing(options),
                  ...linked
                      .getQueryable()
                      .getUseInfiniteQueryOptions(linked.getQueryClient(), linked.getParams(), {
                          select,
                      }),
              },
        client
    );
};

/**
 * Type-safe wrapper around `useSuspenseInfiniteQuery`.
 *
 * If data is expected to have been prefetched already, see {@link useNormalizedPrefetchedSuspenseInfiniteQuery}.
 *
 * @param inf - infinite instance
 * @param params - parameters to compute key+queryFn+pageParams. Can be provided manually, from a previous `populate`, or a `linked.getParams()`
 * @param options - Everything you usually provide to `useSuspenseInfiniteQuery`, minus key + query + page params
 * @param queryClient - Instance of QueryClient to override value coming from context.
 * @returns See [useSuspenseInfiniteQuery](https://tanstack.com/query/latest/docs/framework/react/reference/useSuspenseInfiniteQuery)
 */
export const useNormalizedSuspenseInfiniteQuery = <
    TParams,
    TPageParam,
    TData,
    TPropagatedData,
    TQueryKey extends readonly unknown[],
    TSelectedData = InfiniteData<TPropagatedData, TPageParam>,
>(
    inf: Infinite<TParams, TPageParam, TData, TPropagatedData, TQueryKey>,
    params: TParams,
    {
        select,
        ...options
    }: ComputedOptions<
        UseSuspenseInfiniteQueryOptions<TData, unknown, TSelectedData, TQueryKey, TPageParam>,
        OverriddenUseInfiniteQueryFields
    > & {
        select?: (data: InfiniteData<TPropagatedData, TPageParam>) => TSelectedData;
    } = {},
    queryClient?: QueryClient
): UseSuspenseInfiniteQueryResult<TSelectedData, unknown> => {
    const qc = useQueryClient(queryClient);
    return useSuspenseInfiniteQuery(
        {
            ...withoutKeyHashing(options),
            ...inf.getUseSuspenseInfiniteQueryOptions(qc, params, { select }),
        },
        qc
    );
};

/**
 * Similar to {@link useNormalizedSuspenseInfiniteQuery}.
 *
 * Re-introduces`skipToken`. If provided in lieu of params, entire result is null.
 * Useful when data *should* be loaded, but might not exist at all.
 * e.g. Authors's books are loaded, or no author exist at all.
 *
 * If data is expected to have been prefetched already, see {@link useNormalizedNullablePrefetchedSuspenseInfiniteQuery}.
 *
 * @param inf - infinite instance
 * @param params - parameters to compute key+queryFn+pageParams. Can be provided manually, from a previous `populate`, or a `linked.getParams()` OR `skipToken`
 * @param options - Everything you usually provide to `useSuspenseInfiniteQuery`, minus key + query + page params
 * @param queryClient - Instance of QueryClient to override value coming from context.
 * @returns See [useSuspenseInfiniteQuery](https://tanstack.com/query/latest/docs/framework/react/reference/useSuspenseInfiniteQuery)
 */
export const useNormalizedNullableSuspenseInfiniteQuery = <
    TParams,
    TPageParam,
    TData,
    TPropagatedData,
    TQueryKey extends readonly unknown[],
    TSelectedData = InfiniteData<TPropagatedData, TPageParam>,
>(
    inf: Infinite<TParams, TPageParam, TData, TPropagatedData, TQueryKey>,
    params: SkipToken | TParams,
    {
        select,
        ...options
    }: ComputedOptions<
        UseSuspenseInfiniteQueryOptions<TData, unknown, TSelectedData, TQueryKey, TPageParam>,
        OverriddenUseInfiniteQueryFields
    > & {
        select?: (data: InfiniteData<TPropagatedData, TPageParam>) => TSelectedData;
    } = {},
    queryClient?: QueryClient
): UseSuspenseInfiniteQueryResult<TSelectedData, unknown> | null => {
    const qc = useQueryClient(queryClient);

    const isDisabled = params === skipToken;

    const result = useSuspenseInfiniteQuery(
        isDisabled
            ? {
                  ...skippedSuspenseQueryOptions,
                  ...skippedPageParams,
              }
            : {
                  ...withoutKeyHashing(options),
                  ...inf.getUseSuspenseInfiniteQueryOptions(qc, params, { select }),
              },
        qc
    );
    return isDisabled ? null : result;
};

/**
 * Type-safe wrapper around `useSuspenseQuery`, that enforces the query (and all the downstream dependencies)
 * are prefetched.
 *
 * Note that depending on how preloading is implemented (e.g. via {@link useNormalizedPrefetchInfiniteQuery}) the query
 * may still be in flight.
 *
 * @param linked - prefetched reference to query
 * @param options - Everything you usually provide to `useSuspenseQuery`, minus key + query + page params
 * @returns See [useSuspenseInfiniteQuery](https://tanstack.com/query/latest/docs/framework/react/reference/useSuspenseInfiniteQuery)
 */
export const useNormalizedPrefetchedSuspenseInfiniteQuery = <
    TParams,
    TPageParam,
    TData,
    TPropagatedData,
    TQueryKey extends readonly unknown[],
    TSelectedData = InfiniteData<TPropagatedData, TPageParam>,
>(
    linked: Linked<
        TParams,
        TQueryKey,
        InfiniteData<TData, TPageParam>,
        Infinite<TParams, TPageParam, TData, TPropagatedData, TQueryKey>
    >,
    {
        select,
        ...options
    }: ComputedOptions<
        UseSuspenseInfiniteQueryOptions<TData, unknown, TSelectedData, TQueryKey, TPageParam>,
        OverriddenUseInfiniteQueryFields
    > & {
        select?: (data: InfiniteData<TPropagatedData, TPageParam>) => TSelectedData;
    } = {}
): UseSuspenseInfiniteQueryResult<TSelectedData, unknown> =>
    useSuspenseInfiniteQuery(
        {
            ...withoutKeyHashing(options),
            ...linked
                .getQueryable()
                .getUseSuspenseInfiniteQueryOptions(linked.getQueryClient(), linked.getParams(), {
                    select,
                }),
        },
        linked.getQueryClient()
    );

/**
 * Similar to {@link useNormalizedPrefetchedSuspenseInfiniteQuery}.
 *
 * Re-introduces `skipToken`. If provided in lieu of resource, entire result is null.
 * Useful when data *should* be loaded, but might not exist at all.
 *
 * @param linked - prefetched reference to query
 * @param options - Everything you usually provide to `useSuspenseQuery`, minus key + query + page params
 * @returns See [useSuspenseInfiniteQuery](https://tanstack.com/query/latest/docs/framework/react/reference/useSuspenseInfiniteQuery)
 */
export const useNormalizedNullablePrefetchedSuspenseInfiniteQuery = <
    TParams,
    TPageParam,
    TData,
    TPropagatedData,
    TQueryKey extends readonly unknown[],
    TSelectedData = InfiniteData<TPropagatedData, TPageParam>,
>(
    linked:
        | Linked<
              TParams,
              TQueryKey,
              InfiniteData<TData, TPageParam>,
              Infinite<TParams, TPageParam, TData, TPropagatedData, TQueryKey>
          >
        | SkipToken
        | null
        | undefined,
    {
        select,
        ...options
    }: ComputedOptions<
        UseSuspenseInfiniteQueryOptions<TData, unknown, TSelectedData, TQueryKey, TPageParam>,
        OverriddenUseInfiniteQueryFields
    > & {
        select?: (data: InfiniteData<TPropagatedData, TPageParam>) => TSelectedData;
    } = {}
): UseSuspenseInfiniteQueryResult<TSelectedData, unknown> | null => {
    const isDisabled = !linked || linked === skipToken;
    const client = useLinkedQueryClient(isDisabled ? null : linked.getQueryClient());
    const result = useSuspenseInfiniteQuery(
        isDisabled
            ? {
                  ...skippedSuspenseQueryOptions,
                  ...skippedPageParams,
              }
            : {
                  ...withoutKeyHashing(options),
                  ...linked
                      .getQueryable()
                      .getUseSuspenseInfiniteQueryOptions(
                          linked.getQueryClient(),
                          linked.getParams(),
                          {
                              select,
                          }
                      ),
              },
        client
    );
    return isDisabled ? null : result;
};

/**
 * Type-safe implementation of [usePrefetchInfiniteQuery](https://tanstack.com/query/latest/docs/framework/react/reference/usePrefetchQuery).
 *
 * @param inf - infinite instance
 * @param params - parameters to compute key+queryFn. Can be provided manually, from a previous `populate`, or a `linked.getParams()`
 * @param options - Everything you usually provide to `prefetchInfiniteQuery`, minus key + query + page params
 * @param queryClient - Instance of QueryClient to override value coming from context.
 * @returns A linked query that can be passed to `useNormalizePrefetchedInfinite...` hooks.
 */
export const useNormalizedPrefetchInfiniteQuery = <
    TParams,
    TPageParam,
    TData,
    TPropagatedData,
    TQueryKey extends readonly unknown[],
>(
    inf: Infinite<TParams, TPageParam, TData, TPropagatedData, TQueryKey>,
    params: TParams,
    options?: InfiniteFetchOptions<TData, TQueryKey, TPageParam>,
    queryClient?: QueryClient
): Linked<
    TParams,
    TQueryKey,
    InfiniteData<TData, TPageParam>,
    Infinite<TParams, TPageParam, TData, TPropagatedData, TQueryKey>
> => {
    const qc = useQueryClient(queryClient);

    // Mirrors Tanstack implementation. Only loads initial time, does not "refresh".
    if (!inf.getQueryState(qc, params)) {
        void inf.prefetchInfiniteQuery(qc, params, options);
    }
    return getLinked(inf, params, qc);
};
