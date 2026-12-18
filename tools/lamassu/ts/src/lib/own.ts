import { byCodeUnit } from '#internal/lib/document.js';
import { LamassuUsageError } from '#internal/lib/errors.js';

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

/**
 * Checks a request has only the fields its call (or write op) takes, so a misspelt one is an error rather than silently
 * ignored: a caller without the types, writing `optonal`, would otherwise lose the optional views without a word.
 *
 * @param request - the request as handed in
 * @param call - its call or write op, for the error
 * @param fields - the fields it may have, in code-unit order
 * @throws {LamassuUsageError} naming the first other field, in code-unit order
 */
export const onlyFields = (
    request: Readonly<Record<string, unknown>>,
    call: string,
    fields: readonly string[]
): void => {
    const extra = Object.keys(request)
        .toSorted(byCodeUnit)
        .find(field => !fields.includes(field));
    if (extra !== undefined) {
        throw new LamassuUsageError(
            `A ${call} request takes ${fields.join(', ')}, not ${JSON.stringify(extra)}`
        );
    }
};
