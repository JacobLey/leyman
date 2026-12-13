import type { CompiledView } from '#internal/lib/analyze.js';
import type { RuntimeValue } from '#internal/lib/types.js';
import type { Key } from '#internal/lib/verdict.js';

/**
 * A row as handed in, loaded or returned.
 */
export type Row = Readonly<Record<string, unknown>>;

/**
 * A row as the gate decides on it: the snapshot it took of the columns it read, once each, when it checked them. Rules,
 * fact keys, delegation keys and the returned row all come from the snapshot, never from the object handed in, so an
 * object changed while the gate awaits a loader changes nothing the gate decides or returns.
 */
export interface Prepared {
    /**
     * The checked columns as handed in, copied (arrays copied and frozen): for code rules and returned rows.
     */
    readonly snapshot: Row;
    /**
     * The checked columns as rules read them.
     */
    readonly values: Readonly<Record<string, RuntimeValue>>;
    readonly key: Key;
    readonly keyId: string;
    /**
     * For the rules of an update that see the change: every column as the update leaves it, which `after` reads.
     */
    readonly after?: Readonly<Record<string, RuntimeValue>>;
}

/**
 * One row and one view (or a write's rule set, compiled as a view) to decide.
 */
export interface Pair {
    readonly row: Prepared;
    readonly view: CompiledView;
}

/**
 * Copies some fields of a row.
 *
 * @param row - a row as handed in, loaded or snapshot
 * @param columns - the fields to copy
 * @returns a new object holding them
 */
export const pick = (row: Row, columns: Iterable<string>): Record<string, unknown> => {
    const out: Record<string, unknown> = {};
    for (const column of columns) {
        out[column] = row[column];
    }
    return out;
};

/**
 * Builds the value a caller gets for an allowed row: the columns of every required view as fields, and each optional
 * view as granted (with its columns) or not, under `views`.
 *
 * @param row - the prepared row
 * @param required - the required views, each allowed
 * @param optional - each optional view, and whether it was allowed
 * @returns the row, frozen
 */
export const shapeRow = (
    row: Prepared,
    required: readonly CompiledView[],
    optional: readonly { readonly view: CompiledView; readonly granted: boolean }[]
): Row => {
    const value = pick(
        row.snapshot,
        required.flatMap(view => view.columns)
    );
    const views: Record<string, unknown> = {};
    for (const { view, granted } of optional) {
        views[view.name] = granted
            ? Object.freeze({
                  granted: true,
                  value: Object.freeze(pick(row.snapshot, view.columns)),
              })
            : Object.freeze({ granted: false });
    }
    value.views = Object.freeze(views);
    return Object.freeze(value);
};
