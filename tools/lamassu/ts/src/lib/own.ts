/**
 * Reads an own property of an object the caller handed in, so a name on `Object.prototype` (`constructor`,
 * `toString`, `hasOwnProperty`) never counts as given. Every lookup by a name from a policy or a caller goes through
 * this (or a `Map`).
 *
 * @param record - an object, or anything else (which has no properties)
 * @param name - property name
 * @returns its value, or `undefined` when it isn't an own property
 */
export const own = (record: unknown, name: string): unknown =>
    typeof record === 'object' &&
    record !== null &&
    !Array.isArray(record) &&
    Object.hasOwn(record, name)
        ? (record as Readonly<Record<string, unknown>>)[name]
        : undefined;
