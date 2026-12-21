/**
 * Runs tasks with at most `limit` running at once.
 *
 * @param items - inputs
 * @param limit - how many may run at once
 * @param task - runs one input
 * @returns the results, in input order
 */
export const pool = async <T, R>(
    items: readonly T[],
    limit: number,
    task: (item: T) => Promise<R>
): Promise<R[]> => {
    const results: R[] = [];
    let next = 0;
    await Promise.all(
        Array.from({ length: limit }, async () => {
            while (next < items.length) {
                const index = next;
                next++;
                results[index] = await task(items[index]!);
            }
        })
    );
    return results;
};
