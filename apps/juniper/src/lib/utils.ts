import type { JsonSchema } from './types.js';

/**
 * Check if schemas are deeply equal.
 *
 * @param a - first value to compare
 * @param b - second value to compare
 * @returns are deeply equal
 */
export const isDeepStrictEqual = (a: unknown, b: unknown): boolean => {
    if (typeof a === 'object' && a !== null) {
        if (typeof b !== 'object' || b === null || Array.isArray(a) !== Array.isArray(b)) {
            return false;
        }
        const aKeys = Object.keys(a);
        const bKeys = Object.keys(b);
        return (
            aKeys.length === bKeys.length &&
            aKeys.every(key =>
                isDeepStrictEqual(
                    (a as Record<string, unknown>)[key],
                    (b as Record<string, unknown>)[key]
                )
            )
        );
    }
    return a === b;
};

/**
 * Keywords whose meaning depends on the ones beside them, so a schema with one of them takes no more: the unevaluated
 * keywords only apply to what their siblings didn't evaluate
 * (https://json-schema.org/draft/2020-12/json-schema-core#section-11), and OpenAPI 3.0 ignores whatever is beside a
 * `$ref` (https://spec.openapis.org/oas/v3.0.4.html#reference-object).
 */
const mergesNothing = {
    draft202012: ['unevaluatedItems', 'unevaluatedProperties'],
    openApi30: ['$ref'],
};

/**
 * Merge and `allOf` schema with existing schema's `allOf`.
 *
 * Optimization to re-use schema objects. Never changes what the combined schema accepts.
 *
 * __Modifies schema in place.__
 *
 * Also returns object for convenience.
 *
 * @example
 * mergeAllOf(
 *     {
 *         type: 'string',
 *         allOf: [{ pattern: 'a' }, { pattern: 'b' }],
 *     },
 *     [{ minLength: 1 }, { maxLength: 5 }, { enum: ['abc', 'abcd'] }],
 *     { openApi30: false }
 * ) -> {
 *     type: 'string',
 *     allOf: [
 *         { pattern: 'a', minLength: 1 },
 *         { pattern: 'b', maxLength: 5 },
 *         { enum: ['abc', 'abcd'] }
 *     ]
 * }
 *
 * @param base - base schema object. Modified in place.
 * @param allOf - schema objects to append/merge to `allOf`.
 * @param params - serialization params
 * @param params.openApi30 - open API 3.0 compliant
 * @returns base object, with `allOf` merged
 */
export const mergeAllOf = <S extends JsonSchema<unknown>>(
    base: S,
    allOf: NonNullable<S['allOf']>,
    { openApi30 }: { openApi30: boolean }
): S => {
    if (allOf.length === 0) {
        return base;
    }
    const { allOf: baseAllOf = [] } = base;
    const separate = openApi30 ? mergesNothing.openApi30 : mergesNothing.draft202012;
    for (const schema of allOf) {
        const schemaKeys = new Set(Object.keys(schema));
        // Merge into the first `allOf` entry that does not set any of the same keys differently
        const compatibleIndex = baseAllOf.findIndex(
            baseAll =>
                separate.every(key => !Object.hasOwn(baseAll, key)) &&
                Object.keys(baseAll).every(
                    key => !schemaKeys.has(key) || isDeepStrictEqual(schema[key], baseAll[key])
                )
        );
        const i = compatibleIndex === -1 ? baseAllOf.length : compatibleIndex;
        baseAllOf[i] = {
            ...baseAllOf[i],
            ...schema,
        };
    }
    base.allOf = baseAllOf;
    return base;
};

/**
 * Whether a limit `refSchema` sets is replaced by a stricter one in `baseSchema`, under the keyword of its other form
 * (e.g. `exclusiveMinimum: 3` by `minimum: 5`), rather than dropped. Not for OpenAPI 3.0, where both forms use one.
 *
 * @param key - keyword of `refSchema`
 * @param limit - its value
 * @param baseSchema - schema without `key`
 * @returns whether every value within the limits of `baseSchema` is within `limit`
 */
const isLimitReplaced = (
    key: string,
    limit: unknown,
    { exclusiveMaximum, exclusiveMinimum, maximum, minimum }: JsonSchema<unknown>
): boolean => {
    switch (key) {
        case 'minimum': {
            return typeof exclusiveMinimum === 'number' && exclusiveMinimum >= (limit as number);
        }
        case 'exclusiveMinimum': {
            return typeof minimum === 'number' && minimum > (limit as number);
        }
        case 'maximum': {
            return typeof exclusiveMaximum === 'number' && exclusiveMaximum <= (limit as number);
        }
        case 'exclusiveMaximum': {
            return typeof maximum === 'number' && maximum < (limit as number);
        }
        default: {
            return false;
        }
    }
};

/**
 * Dedupe attributes between `$ref` and schema.
 * Apply defaults in case of "hidden" properties.
 *
 * @param params - required params
 * @param params.baseSchema - schema that includes `$ref`
 * @param params.defaultValues - dictionary of default values (defined per schema)
 * @param params.refPath - path to ref
 * @param params.refSchema - schema pointed to by `$ref`
 * @returns JSON schema with `$ref`, and the keywords of `refSchema` that `baseSchema` dropped and that have no default to
 * write in their place
 */
export const mergeRef = <T>({
    baseSchema,
    defaultValues,
    refPath,
    refSchema,
}: {
    baseSchema: JsonSchema<T>;
    defaultValues: Record<string, unknown>;
    refPath: string;
    refSchema: JsonSchema<T>;
}): { merged: JsonSchema<T>; dropped: string[] } => {
    const output: JsonSchema<T> = {};
    const dropped: string[] = [];

    const baseKeys = Object.keys(baseSchema);

    for (const baseKey of baseKeys) {
        if (!isDeepStrictEqual(baseSchema[baseKey], refSchema[baseKey])) {
            output[baseKey] = baseSchema[baseKey];
        }
    }

    for (const [refKey, refValue] of Object.entries(refSchema)) {
        if (Object.hasOwn(baseSchema, refKey)) {
            continue;
        }
        if (Object.hasOwn(defaultValues, refKey)) {
            output[refKey] = defaultValues[refKey];
        } else if (!isLimitReplaced(refKey, refValue, baseSchema)) {
            dropped.push(refKey);
        }
    }

    return { merged: { ...output, $ref: refPath }, dropped };
};

/**
 * Whether a value is an object JSON could hold, rather than an array or an instance of a class.
 *
 * @param value - value to check
 * @returns whether JSON could hold it as an object
 */
export const isPlainObject = (value: unknown): value is Record<string, unknown> => {
    if (typeof value !== 'object' || value === null) {
        return false;
    }
    const prototype: unknown = Object.getPrototypeOf(value);
    return prototype === null || prototype === Object.prototype;
};

/**
 * Deep copy of the plain objects and arrays in JSON. Other values (e.g. a `Date` in metadata) are kept as is.
 *
 * Copying the values a schema is given (e.g. `default`) keeps it immutable however the caller changes them later.
 * Serializing may place a schema's own arrays and objects (e.g. `examples`) in the output, or the same object in several
 * places. Copying once, as the JSON leaves Juniper, keeps the schema immutable however the output is modified.
 *
 * @param value - plain objects and arrays, or a scalar
 * @returns copy that shares no objects with the value, or within itself
 */
export const copyJson = <T>(value: T): T => {
    if (Array.isArray(value)) {
        return value.map(item => copyJson<unknown>(item)) as T;
    }
    if (!isPlainObject(value)) {
        return value;
    }
    // Spread keeps symbol keys, which `customSchema` passes through
    const copy = { ...value } as Record<string, unknown>;
    for (const key of Object.keys(copy)) {
        copy[key] = copyJson(copy[key]);
    }
    return copy as T;
};

/**
 * Percent-encodings of the characters a URI fragment may hold as they are, besides those `encodeURIComponent` already
 * leaves: `$ & + , / : ; = ? @`. See {@link definitionRef}.
 */
const fragmentEscapes = /%(?:2[46BCF]|3[ABDF]|40)/gv;

/**
 * The `$ref` to a definition: its name appended to the definitions path as a JSON Pointer segment in URI fragment form.
 * `~` is escaped as `~0` and `/` as `~1` (RFC 6901 §3, https://www.rfc-editor.org/rfc/rfc6901#section-3), then each
 * UTF-8 byte of a character outside RFC 3986's `fragment` (https://www.rfc-editor.org/rfc/rfc3986#section-3.5) is
 * percent-encoded in uppercase (RFC 6901 §6, https://www.rfc-editor.org/rfc/rfc6901#section-6). So the definition
 * `a/b c` is `#/$defs/a~1b%20c`, while the key in `$defs` stays `a/b c`. A lone surrogate, which has no UTF-8, is
 * encoded as U+FFFD.
 *
 * @param path - definitions path, already a URI fragment (e.g. `#/$defs/`)
 * @param name - key of the definition, e.g. `User`
 * @returns `$ref` value
 */
export const definitionRef = (path: string, name: string): string =>
    path +
    encodeURIComponent(name.replaceAll('~', '~0').replaceAll('/', '~1').toWellFormed()).replaceAll(
        fragmentEscapes,
        kept => decodeURIComponent(kept)
    );

/**
 * Checks the value of a count keyword (`minLength`, `maxItems`, `minProperties`...): a non-negative integer of any
 * size, as JSON Schema requires (https://json-schema.org/draft/2020-12/json-schema-validation#section-6.3.1), or
 * `Infinity` for a maximum, which sets no limit, so is left out of the schema. Anything else would be written as an invalid schema
 * (`Infinity` and `NaN` serialize as `null`), or silently left out of it.
 *
 * @param keyword - name of the keyword, for the error
 * @param value - its value, if given
 * @param isMaximum - whether `Infinity` is allowed, as no limit
 * @throws {RangeError} when the value is not allowed
 */
export const checkCount = (
    keyword: string,
    value: number | undefined,
    isMaximum: boolean
): void => {
    if (
        value === undefined ||
        // eslint-disable-next-line unicorn/prefer-number-is-safe-integer -- JSON Schema's counts have no size limit
        (Number.isInteger(value) && value >= 0) ||
        (isMaximum && value === Number.POSITIVE_INFINITY)
    ) {
        return;
    }
    throw new RangeError(
        `${keyword} must be a non-negative integer${isMaximum ? ', or Infinity for no limit' : ''}, got ${value}`
    );
};

/**
 * Checks the value of `minimum`, `maximum` or their exclusive forms: a number, or the infinity on the side that sets
 * no limit (`-Infinity` for a minimum, `Infinity` for a maximum), which is left out of the schema. `NaN` would be
 * silently left out, and the other infinity written as `null`, an invalid schema.
 *
 * @param keyword - name of the keyword, for the error
 * @param value - its value
 * @param noLimit - the infinity that sets no limit
 * @throws {RangeError} when the value is not allowed
 */
export const checkLimit = (keyword: string, value: number, noLimit: number): void => {
    if (value === noLimit || Number.isFinite(value)) {
        return;
    }
    throw new RangeError(
        `${keyword} must be a finite number, or ${noLimit} for no limit, got ${value}`
    );
};

/**
 * Checks the value of `multipleOf`: a finite number above 0, as JSON Schema requires
 * (https://json-schema.org/draft/2020-12/json-schema-validation#section-6.2.1).
 *
 * @param value - its value
 * @throws {RangeError} when the value is not allowed
 */
export const checkMultipleOf = (value: number): void => {
    if (Number.isFinite(value) && value > 0) {
        return;
    }
    throw new RangeError(`multipleOf must be a finite number above 0, got ${value}`);
};
