import type { Query, QueryClient } from '@tanstack/react-query';
import type { Queryable } from './queryable.js';
import type { LinksActive } from './types.js';
import { replaceEqualDeep } from '@tanstack/react-query';
import { hashQueryKey } from './queryable.js';

const links: { active: LinksActive | null } = { active: null };

/**
 * Runs `propagate` callbacks, with the context `link()` calls inside them read.
 *
 * @param active - context for links
 * @param propagate - runs the callbacks
 * @returns what `propagate` returns
 */
export const withLinksActive = <T>(active: LinksActive, propagate: () => T): T => {
    // Propagating may propagate another query, e.g. by calling the `select` of its options
    const previous = links.active;
    links.active = active;
    try {
        return propagate();
    } finally {
        links.active = previous;
    }
};
export const getLinksActive = (): LinksActive | null => links.active;

/**
 * At a high level, just a combination of "queryable" + some params capable of
 * querying it.
 *
 * Existence of instances of this class are generally an indication that the
 * queryable has been "prefetched" with the provided params.
 *
 * Note that doesn't mean a value currently exists in cache (the request may still be in flight)
 * but encourages an optimized waterfall.
 *
 * By passing these instances to "prefetched" hooks, users should not only get better type
 * safety but overall performance improvements.
 *
 * @template TParams - User provided input for each query
 * @template TQueryKey - resulting TanstackQuery queryKey type from params
 * @template TData - type of data store in query cache
 * @template TQueryable - queryable instance
 */
export class Linked<
    TParams,
    TQueryKey extends readonly unknown[],
    TData,
    TQueryable extends Queryable<TParams, TQueryKey, TData>,
> {
    readonly #queryable: TQueryable;
    readonly #params: TParams;
    readonly #queryClient: QueryClient;

    public constructor(queryable: TQueryable, params: TParams, queryClient: QueryClient) {
        this.#queryable = queryable;
        this.#params = params;
        this.#queryClient = queryClient;
    }

    public getQueryable(): TQueryable {
        return this.#queryable;
    }

    public getParams(): TParams {
        return this.#params;
    }

    public getQueryClient(): QueryClient {
        return this.#queryClient;
    }
}

// Held by the cache's own query object, so links go when TanStack removes the query
const linkedByQuery = new WeakMap<Query<any, any, any, any>, WeakMap<object, unknown>>();

/**
 * The {@link Linked} of a query, the same instance every time for the same params.
 *
 * TanStack keeps the parts of a `select` result that didn't change, so only the components that read a changed part
 * render again. It compares arrays and plain objects, and takes any other new object as a change, a `Linked` included.
 *
 * @template TParams - User provided input for each query
 * @template TQueryKey - resulting TanstackQuery queryKey type from params
 * @template TData - type of data store in query cache
 * @template TQueryable - queryable instance
 * @param queryable - resource or infinite
 * @param params - user provided params
 * @param queryClient - client whose cache holds the query
 * @param queryHash - TanStack's hash of the query's key, computed if not given
 * @returns link to the query
 */
export const getLinked = <
    TParams,
    TQueryKey extends readonly unknown[],
    TData,
    TQueryable extends Queryable<TParams, TQueryKey, TData>,
>(
    queryable: TQueryable,
    params: TParams,
    queryClient: QueryClient,
    queryHash: string = hashQueryKey(queryClient, queryable.getKey(params))
): Linked<TParams, TQueryKey, TData, TQueryable> => {
    const query = queryClient.getQueryCache().get(queryHash);
    if (!query) {
        // Already removed, e.g. with a `gcTime` of 0
        return new Linked(queryable, params, queryClient);
    }
    let byQueryable = linkedByQuery.get(query);
    if (!byQueryable) {
        byQueryable = new WeakMap();
        linkedByQuery.set(query, byQueryable);
    }
    const existing = byQueryable.get(queryable) as
        | Linked<TParams, TQueryKey, TData, TQueryable>
        | undefined;
    if (
        // Clients may share a cache
        existing?.getQueryClient() === queryClient &&
        // The key may leave out some of the params, which `queryFn` still gets
        replaceEqualDeep(existing.getParams(), params) === existing.getParams()
    ) {
        return existing;
    }
    const linked = new Linked<TParams, TQueryKey, TData, TQueryable>(
        queryable,
        params,
        queryClient
    );
    byQueryable.set(queryable, linked);
    return linked;
};
