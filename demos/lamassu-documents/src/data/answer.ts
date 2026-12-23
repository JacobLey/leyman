/**
 * Answers a batch of a row fact's keys, as a gate's loader must: each key with the value a query found for it, and
 * `absent` for a key it found nothing for (no row of the relation, or a null key, which matches none).
 *
 * @template K - a key, as the gate gives it
 * @template I - what a key is found by, such as an id
 * @template V - a value
 * @param keys - the keys the gate asked for
 * @param idOf - what a key is found by
 * @param found - the values the query found, by that
 * @param absent - the value of a key it found nothing for
 * @returns an answer for each key
 */
export const answerEach = <K, I, V>(
    keys: readonly K[],
    idOf: (key: K) => I,
    found: ReadonlyMap<I, V>,
    absent: V
): { readonly key: K; readonly value: V }[] =>
    keys.map(key => ({ key, value: found.get(idOf(key)) ?? absent }));

/**
 * Puts the rows a query found in the order of the keys asked for, as a resource's `load` must return them.
 *
 * @template R - a row
 * @param keys - the keys the gate asked for
 * @param rows - the rows found, in any order
 * @returns each key's row, or `null` when it has none
 */
export const rowEach = <R extends { readonly id: number }>(
    keys: readonly { readonly id: number }[],
    rows: readonly R[]
): (R | null)[] => {
    const byId = new Map(rows.map(row => [row.id, row]));
    return keys.map(key => byId.get(key.id) ?? null);
};
