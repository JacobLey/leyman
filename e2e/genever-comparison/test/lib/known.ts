import type { GenerateResult } from '#test/lib/differential.js';
import type { Finding } from '#test/lib/values.js';

const invalidPattern = 'Invalid regular expression';

/**
 * The answers of an implementation that ran as it should: generating, or failing on a mistake in the schema.
 */
const schemaAnswers: ReadonlySet<string> = new Set([
    'ok',
    'invalid',
    'strict',
    'unsupported',
    'load',
]);

/**
 * Names a discrepancy that is already known and left undecided, so a long run keeps looking for others:
 *
 * - `pattern dialect`: the TypeScript genever checks a `pattern` (or `patternProperties` key) is an ECMAScript regular
 *   expression with the `u` flag, as JSON Schema says it is, while genever-go parses it with RE2, rejecting only
 *   patterns no dialect reads. So `(?i)a` or `\A` is an invalid schema to one, and `[^]` to the other.
 *   Only where the other generates, or fails on a mistake in the schema, so a crash, panic or hang beside it is still
 *   found. That mistake may be another than the pattern, at another pointer: the first mistake one finds may be a
 *   pattern only it rejects, before one both reject, as of `{ "patternProperties": { "\\Q.\\E": true, "^a": { "anyOf":
 *   [] } } }`.
 *
 * @param ts - the TypeScript genever's answer
 * @param go - genever-go's
 * @returns the known discrepancy's name, or `null`
 */
export const classifyKnown = (ts: GenerateResult, go: GenerateResult): string | null => {
    const isDialect = (side: GenerateResult, other: GenerateResult): boolean =>
        side.kind === 'invalid' &&
        side.message?.startsWith(invalidPattern) === true &&
        schemaAnswers.has(other.kind);
    return isDialect(ts, go) || isDialect(go, ts) ? 'pattern dialect' : null;
};

/**
 * Whether a value holds a number an int64 can't hold: every float64 that large is an integer.
 *
 * @param value - JSON value
 * @returns whether it holds one
 */
const hasLargeInteger = (value: unknown): boolean => {
    if (typeof value === 'number') {
        return Math.abs(value) >= 2 ** 63;
    }
    if (typeof value === 'object' && value !== null) {
        return Object.values(value).some(member => hasLargeInteger(member));
    }
    return false;
};

/**
 * A key of a schema that names a member every object has, by its prototype.
 */
const prototypeMember = new RegExp(
    `"(?:${Object.getOwnPropertyNames(Object.prototype).join('|')})":`,
    'v'
);

/**
 * Names a value-level finding that is already known and left undecided, as {@link classifyKnown} does:
 *
 * - `pattern dialect`: as for {@link classifyKnown}, genever-go rejects a pattern the TypeScript genever accepts.
 * - `int64 range`: genever-go writes `integer` as `int64`, as its README says, so it rejects a valid integer of 2^63 or
 *   more, such as `1e20` of `{ "type": "integer" }`.
 * - `prototype member`: TypeScript gives an object literal the members of `Object.prototype`, so `{}` isn't a
 *   `{ constructor?: string }`, the type of `{ "properties": { "constructor": { "type": "string" } } }`.
 * - `pattern index`: the TypeScript genever types `patternProperties` as an index signature of every key (`string`,
 *   unless the pattern is a literal prefix), as Juniper does, which a declared property's value must match too, though
 *   the pattern may not apply to its key: `{ "properties": { "A": { "type": "number" } }, "patternProperties":
 *   { "^[a-z]+$": { "type": "string" } }, "additionalProperties": false }` is `{ A?: number } & Record<string, string>`,
 *   and `{ "A": 1 }` isn't one. Told apart only by the schema having `patternProperties`, so it may hide another
 *   finding there.
 *
 * @param finding - what a value-level batch found
 * @returns the known discrepancy's name, or `null`
 */
export const classifyKnownValue = (finding: Finding): string | null => {
    if (finding.signature.startsWith(`go generate: ${invalidPattern}`)) {
        return 'pattern dialect';
    }
    if (finding.signature === 'go rejected a valid value' && hasLargeInteger(finding.value)) {
        return 'int64 range';
    }
    if (finding.signature === 'ts rejects a valid value') {
        const schema = JSON.stringify(finding.schema);
        if (prototypeMember.test(schema)) {
            return 'prototype member';
        }
        if (schema.includes('"patternProperties":')) {
            return 'pattern index';
        }
    }
    return null;
};
