/**
 * Answers a batch of keys in order, as a gate's loader must: the value found for each key, and `absent` for a key
 * nothing was found for (no row of the relation, or a null key, which matches none).
 *
 * @template K - a key
 * @template V - a value
 * @param keys - the keys the gate asked for
 * @param found - the value of each key the query found, never `null`
 * @param absent - the value of a key it didn't
 * @returns one value per key
 */
export const answerEach = <K, V>(
    keys: readonly K[],
    found: Iterable<readonly [K, V]>,
    absent: V
): V[] => {
    const byKey = new Map(found);
    return keys.map(key => byKey.get(key) ?? absent);
};
