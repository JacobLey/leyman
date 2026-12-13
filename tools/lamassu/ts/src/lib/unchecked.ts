declare const uncheckedValue: unique symbol;

/**
 * A value from the datastore that the gate hasn't checked: a row a loader or fetcher returned. Its fields can't be read
 * in the types; only the gate turns it into a value the app uses. A data module that returns only unchecked values
 * (and keeps its database client to itself) leaves the gate the one way to read them.
 *
 * At run time it is the value itself.
 *
 * @template T - the value
 */
export interface Unchecked<T> {
    readonly [uncheckedValue]: T;
}

/**
 * The unchecked form of values, `null` staying `null`. Rows of several shapes become one `Unchecked` of their union, so
 * a call that takes them infers one row type.
 *
 * @template T - the values
 */
export type UncheckedOf<T> = [Exclude<T, null>] extends [never]
    ? null
    : Unchecked<Exclude<T, null>> | (null extends T ? null : never);

/**
 * Marks values from the datastore as unchecked. It changes only their type.
 *
 * @template T - the values
 * @param values - rows (or `null`s) as a loader or fetcher returns them
 * @returns the same values, typed as unchecked
 */
export const unchecked = <T>(values: readonly T[]): readonly UncheckedOf<T>[] =>
    values as readonly unknown[] as readonly UncheckedOf<T>[];
