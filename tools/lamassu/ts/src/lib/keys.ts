import type { CompiledResource } from '#internal/lib/analyze.js';
import type { Row } from '#internal/lib/prepared.js';
import type { Key } from '#internal/lib/verdict.js';
import { isObject } from '#internal/lib/document.js';
import { own } from '#internal/lib/own.js';
import { checkValue, describeValue } from '#internal/lib/types.js';

/**
 * The id of a key, from the values rules read of its columns, in the key's order.
 *
 * @param values - one per key column, as rules read it
 * @returns their id: equal for equal values, and only for them
 */
export const idOf = (values: readonly unknown[]): string => JSON.stringify(values);

/**
 * The id of some columns of a row, from the values rules read (a `bigint` as its number): how the gate tells keys
 * apart, so two encodings of one key share an id.
 *
 * @param resource - the row's resource
 * @param columns - the columns to read, such as its key or a fact's key
 * @param row - the row, or a key holding those columns
 * @returns their id, or `undefined` when a column holds neither null nor a value of its type
 */
export const columnsIdOf = (
    resource: CompiledResource,
    columns: readonly string[],
    row: Row
): string | undefined => {
    try {
        return idOf(
            columns.map(column => {
                const value = own(row, column);
                // A null names no row, whatever the column's type: a fact key holding one matches none
                return value === null
                    ? null
                    : checkValue(resource.columns.get(column)!, value, message => {
                          throw new TypeError(message);
                      }).value;
            })
        );
    } catch {
        // The values are plain data, so a failed check is the one thing that throws here
        return undefined;
    }
};

const unanswered = (key: Key): string =>
    `didn't answer key ${JSON.stringify(key)} (null is an answer; a missing one fails closed)`;

/**
 * Reads what a row fact's loader answered (SPEC.md, "Loaders"): one `{ key, value }` per key asked, in any order. An
 * answer is told by the key it names, never by its place in the list, since nothing about a value out of place would
 * show whose it is.
 *
 * @param resource - the resource the fact is of
 * @param columns - the fact's key columns
 * @param keys - the keys asked for, by id
 * @param answers - what the loader returned
 * @param fail - makes the error for an answer that breaks the contract
 * @returns each key's value, as the loader gave it, by the key's id
 * @throws {Error} the error `fail` makes, unless each key is answered once and nothing else is
 */
export const answersByKey = (
    resource: CompiledResource,
    columns: readonly string[],
    keys: ReadonlyMap<string, Key>,
    answers: unknown,
    fail: (message: string) => Error
): ReadonlyMap<string, unknown> => {
    if (!Array.isArray(answers)) {
        throw fail(
            `must return an array of { key, value }, one for each key, got ${describeValue(answers)}`
        );
    }
    const values = new Map<string, unknown>();
    for (const [index, answer] of (answers as readonly unknown[]).entries()) {
        const key = own(answer, 'key');
        if (!isObject(key)) {
            throw fail(
                `answer ${index} must be { key, value }, with the key it answers, got ${describeValue(answer)}`
            );
        }
        // A key whose columns aren't of their types is none of those asked
        const id = columnsIdOf(resource, columns, key) ?? '';
        const asked = keys.get(id);
        if (asked === undefined) {
            const given = columns.map(column => `${column}: ${describeValue(own(key, column))}`);
            throw fail(`answer ${index} is for a key it wasn't asked for (${given.join(', ')})`);
        }
        if (values.has(id)) {
            throw fail(`answered key ${JSON.stringify(asked)} twice`);
        }
        const value = own(answer, 'value');
        if (value === undefined) {
            throw fail(unanswered(asked));
        }
        values.set(id, value);
    }
    for (const [id, key] of keys) {
        if (!values.has(id)) {
            throw fail(unanswered(key));
        }
    }
    return values;
};

/**
 * Reads what a resource's `load` answered (SPEC.md, "Loaders"): one row, or null, per key asked, in order. A row holds
 * its own key, which the caller compares with the one asked, so a row out of place is noticed.
 *
 * @param keys - the keys asked for
 * @param answers - what the loader returned
 * @param fail - makes the error for an answer that breaks the contract
 * @returns one answer per key
 * @throws {Error} the error `fail` makes, unless there is one answer per key
 */
export const answersInOrder = (
    keys: readonly Key[],
    answers: unknown,
    fail: (message: string) => Error
): readonly unknown[] => {
    if (!Array.isArray(answers)) {
        throw fail(
            `must return an array, with a row or null for each key, in order, got ${describeValue(answers)}`
        );
    }
    for (const [index, key] of keys.entries()) {
        if (answers[index] === undefined) {
            throw fail(unanswered(key));
        }
    }
    if (answers.length > keys.length) {
        throw fail(`returned ${answers.length} answers for ${keys.length} keys`);
    }
    return answers;
};
