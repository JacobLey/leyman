import type { PageOrder } from '#internal/lib/paging.js';
import { byCodeUnit } from '#internal/lib/document.js';

type Row = Readonly<Record<string, unknown>>;

/**
 * Compares two non-null values of one scalar column as SPEC.md section 7.7 orders them: numbers (integers and
 * timestamps' milliseconds) by value, strings by code unit, `false` before `true` (as `'false'` comes before
 * `'true'`).
 *
 * @param a - a value
 * @param b - another of the same type
 * @returns negative, zero or positive
 */
const compareValues = (a: unknown, b: unknown): number =>
    typeof a === 'number' ? a - (b as number) : byCodeUnit(String(a), String(b));

/**
 * Orders rows (or positions) by a page's order, then by key ascending.
 *
 * @param order - the page's order
 * @param key - the resource's key columns
 * @returns a comparator of two rows
 */
export const compareBy =
    (order: readonly PageOrder[], key: readonly string[]) =>
    (a: Row, b: Row): number => {
        const columns: readonly PageOrder[] = [
            ...order,
            ...key.map(column => ({ column, direction: 'asc' as const })),
        ];
        for (const { column, direction, nulls } of columns) {
            const [x, y] = [a[column] ?? null, b[column] ?? null];
            if (x === null || y === null) {
                if (x !== y) {
                    // A null is first or last whatever the direction
                    return (x === null) === (nulls === 'first') ? -1 : 1;
                }
                continue;
            }
            const compared = compareValues(x, y);
            if (compared !== 0) {
                return direction === 'asc' ? compared : -compared;
            }
        }
        return 0;
    };

/**
 * The rows strictly after a position, in a page's order then by key: what a fetcher of an ordered page hands out.
 *
 * @param rows - every candidate row
 * @param order - the page's order
 * @param key - the resource's key columns
 * @param after - the position to start after, or `null` from the start
 * @returns the rows after it, in order
 */
export const rowsAfter = (
    rows: readonly Row[],
    order: readonly PageOrder[],
    key: readonly string[],
    after: Row | null
): readonly Row[] => {
    const compare = compareBy(order, key);
    return rows.toSorted(compare).filter(row => after === null || compare(row, after) > 0);
};
