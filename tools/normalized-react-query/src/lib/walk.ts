/**
 * What happens at most once per query in a {@link Walk}:
 * - `propagate`: links are made from its data, and a failure below them fails the walk
 * - `propagate-isolated`: links are made from its data, and a failure below them is kept from the walk
 * - `revalidate`: it is refetched in the background if stale
 */
export type WalkStep = 'propagate' | 'propagate-isolated' | 'revalidate';

/**
 * Everything reached from one starting query, by following links.
 *
 * Links form a graph, not a tree: two queries may link to each other, and many may link to the same one. Each query is
 * propagated once however many links lead to it, so a cycle ends, and the work grows with the number of queries rather
 * than the number of paths through them.
 *
 * A query reached under `isolateErrors` is propagated again when a link without it leads there too, as its failures now
 * count.
 */
export class Walk {
    readonly #taken = new Map<unknown, Record<WalkStep, Set<string>>>();

    /**
     * Starts from a query that is about to be loaded and propagated, so a link back to it does neither again.
     *
     * @param queryable - resource or infinite
     * @param queryHash - TanStack's hash of the query's key
     * @returns where the links below it are noted
     */
    public static from(queryable: unknown, queryHash: string): Walk {
        const walk = new Walk();
        walk.take('propagate', queryable, queryHash);
        walk.take('revalidate', queryable, queryHash);
        return walk;
    }

    /**
     * Whether this is the first time the walk takes a step for a query, which the caller then has to take.
     *
     * @param step - what is about to happen
     * @param queryable - resource or infinite. Two that share a key may propagate differently, so each is its own.
     * @param queryHash - TanStack's hash of the query's key
     * @returns `true` the first time only
     */
    public take(step: WalkStep, queryable: unknown, queryHash: string): boolean {
        let taken = this.#taken.get(queryable);
        if (!taken) {
            taken = {
                propagate: new Set(),
                'propagate-isolated': new Set(),
                revalidate: new Set(),
            };
            this.#taken.set(queryable, taken);
        }
        if (
            taken[step].has(queryHash) ||
            // Its failures already fail the walk
            (step === 'propagate-isolated' && taken.propagate.has(queryHash))
        ) {
            return false;
        }
        taken[step].add(queryHash);
        return true;
    }
}
