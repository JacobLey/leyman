import * as fc from 'fast-check';

/**
 * A JSON value, as read from a schema file.
 */
export type Json =
    | boolean
    | number
    | string
    | readonly Json[]
    | { readonly [key: string]: Json }
    | null;

/**
 * Keys of properties and definitions: plain names, and ones that test pointer encoding (`/`, `~`, `%`, non-ASCII), code
 * unit order (integer-like keys, an astral character before U+FF5E), names that collide once made identifiers, and
 * names of `Object`'s own members.
 */
const keys = [
    'a',
    'b',
    'A',
    'B',
    'aB',
    'a_b',
    'a-b',
    'A B',
    '10',
    '9',
    '012',
    '',
    'a/b',
    '~',
    '%',
    'é',
    '\u{1F600}',
    '\u{FF5E}',
    'Schema',
    'toString',
    'constructor',
    '__proto__',
    '-',
    'a,b',
    "q'r",
    '`',
    '"',
] as const;

const keyArbitrary = fc.constantFrom(...keys);

/**
 * Small JSON values, for `enum`, `const`, `default` and the like: every type, without lone surrogates (a Go string
 * can't hold one, which genever-go documents as a syntax error).
 */
export const smallJson: fc.Arbitrary<Json> = fc.letrec<{ value: Json }>(tie => ({
    value: fc.oneof(
        { depthSize: 'small', maxDepth: 3, withCrossShrink: true },
        fc.constantFrom<Json>(
            null,
            true,
            false,
            0,
            1,
            -1,
            1.5,
            1e20,
            -0.25,
            2 ** 53 + 2,
            '',
            'a',
            'b',
            '1',
            'é'
        ),
        fc.string({ unit: 'grapheme', maxLength: 4 }),
        fc
            .double({ noNaN: true, noDefaultInfinity: true })
            .map(value => (Object.is(value, -0) ? 0 : value)),
        fc.array(tie('value'), { maxLength: 3 }),
        fc.dictionary(keyArbitrary, tie('value'), { maxKeys: 3 }).map(record => ({ ...record }))
    ),
})).value;

/**
 * An object with each entry, as its own properties, so a `__proto__` key is a property like any other, as `JSON.parse`
 * makes it.
 *
 * @param entries - keys and values
 * @returns the object
 */
const fromEntries = (entries: readonly (readonly [string, Json])[]): Json =>
    Object.fromEntries(entries);

const typeNames = ['array', 'boolean', 'integer', 'null', 'number', 'object', 'string'] as const;

/**
 * Patterns both regular expression dialects read alike: literals (which genever types as template literals), escapes,
 * classes and groups.
 */
const commonPatterns = [
    '^a',
    'a$',
    '^ab$',
    'a',
    '^a\\.b',
    '^\\$',
    'a\\$',
    '^[a-z]*$',
    '\\d+',
    '^\\p{L}+$',
    '\\x41',
    '\\/',
    '\\0',
    'é',
    '^\u{1F600}$',
    '.',
    '',
    '(',
    '[',
    '\\',
    'a**',
] as const;

/**
 * Patterns the dialects read differently: ECMAScript's (the dialect JSON Schema names) and RE2's, which genever-go
 * checks patterns with. Kept apart, as each is a known difference (see `known.ts`).
 */
export const dialectPatterns = [
    '(?=a)',
    '(?<=a)b',
    '(?<n>a)\\k<n>',
    '(?i)a',
    '(?i:a)',
    '\\A',
    '(?P<n>a)',
    '[[:alpha:]]',
    'a{2,1}',
    'a{1001}',
    'a{,3}',
    '\\u0041',
    '\\u{41}',
    '\\cA',
    '\\-',
    '[\\d-z]',
    '[^]',
    '\\p{Script=Greek}',
    '\\Z',
    '\\z',
    '\\Q.\\E',
    '\\8',
    ']',
    '{',
] as const;

const patternArbitrary = fc.oneof(
    { weight: 40, arbitrary: fc.constantFrom(...commonPatterns) },
    { weight: 2, arbitrary: fc.constantFrom(...dialectPatterns) },
    { weight: 1, arbitrary: fc.constant(1) }
);

const formats = [
    'date-time',
    'date',
    'email',
    'uri',
    'uuid',
    'int64',
    'binary',
    'byte',
    'unknown-format',
] as const;

/**
 * A count: usually a small non-negative integer, sometimes one a keyword rejects.
 */
const countArbitrary = fc.oneof(
    { weight: 10, arbitrary: fc.integer({ min: 0, max: 4 }) },
    { weight: 1, arbitrary: fc.constantFrom<Json>(-1, 1.5, 'a', null, 1e20, 2) }
);

const numberArbitrary = fc.oneof(
    { weight: 10, arbitrary: fc.constantFrom<Json>(0, 1, -1, 2.5, 10, 1e20, -1e20) },
    { weight: 1, arbitrary: fc.constantFrom<Json>('1', true, false, null) }
);

const refs = [
    '#',
    '#/$defs/A',
    '#/$defs/B',
    '#/$defs/a',
    '#/$defs/10',
    '#/$defs/a~1b',
    '#/$defs/%C3%A9',
    '#/$defs/%25',
    '#/$defs/Missing',
    '#/definitions/A',
    '#/definitions/a',
    '#/components/schemas/A',
    '#/components/schemas/a',
    '#/properties/a',
    '#/items',
    '#/type/foo',
    '#node',
    '#a',
    'a.json',
    'other.json#/$defs/A',
    'https://[',
    '#/%E0%A4%A',
] as const;

const refArbitrary = fc.oneof(
    { weight: 20, arbitrary: fc.constantFrom<Json>(...refs) },
    { weight: 1, arbitrary: fc.constant<Json>(1) }
);

/**
 * Builds the keywords of a schema object.
 *
 * @param schema - arbitrary of a subschema
 * @returns arbitrary of `[keyword, value]` entries
 */
const keywordEntries = (
    schema: fc.Arbitrary<Json>
): fc.Arbitrary<readonly (readonly [string, Json])[]> => {
    const schemas = fc.array(schema, { maxLength: 3 });
    const properties = fc.array(fc.tuple(keyArbitrary, schema), { maxLength: 3 }).map(fromEntries);
    const entry = <T extends Json>(
        name: string,
        value: fc.Arbitrary<T>
    ): fc.Arbitrary<readonly [string, Json]> => value.map(json => [name, json] as const);

    const keyword = fc.oneof(
        // Type
        {
            weight: 40,
            arbitrary: entry(
                'type',
                fc.oneof(
                    { weight: 10, arbitrary: fc.constantFrom(...typeNames) },
                    {
                        weight: 3,
                        arbitrary: fc.array(fc.constantFrom(...typeNames), { maxLength: 3 }),
                    },
                    {
                        weight: 1,
                        arbitrary: fc.constantFrom<Json>('date', 1, [], ['string', 'date']),
                    }
                )
            ),
        },
        {
            weight: 6,
            arbitrary: entry(
                'enum',
                fc.oneof(
                    { weight: 10, arbitrary: fc.array(smallJson, { maxLength: 4 }) },
                    { weight: 1, arbitrary: fc.constant('a') }
                )
            ),
        },
        { weight: 4, arbitrary: entry('const', smallJson) },
        // String
        { weight: 3, arbitrary: entry('minLength', countArbitrary) },
        { weight: 3, arbitrary: entry('maxLength', countArbitrary) },
        { weight: 4, arbitrary: entry('pattern', patternArbitrary) },
        {
            weight: 3,
            arbitrary: entry(
                'format',
                fc.oneof(
                    { weight: 10, arbitrary: fc.constantFrom(...formats) },
                    { weight: 1, arbitrary: fc.constant(1) }
                )
            ),
        },
        // Number
        { weight: 3, arbitrary: entry('minimum', numberArbitrary) },
        { weight: 3, arbitrary: entry('maximum', numberArbitrary) },
        { weight: 2, arbitrary: entry('exclusiveMinimum', numberArbitrary) },
        { weight: 2, arbitrary: entry('exclusiveMaximum', numberArbitrary) },
        { weight: 2, arbitrary: entry('multipleOf', fc.constantFrom<Json>(1, 0.5, 2, 0, -1, 'a')) },
        // Array
        {
            weight: 8,
            arbitrary: entry(
                'items',
                fc.oneof(
                    { weight: 8, arbitrary: schema },
                    { weight: 2, arbitrary: schemas },
                    { weight: 1, arbitrary: fc.constant('string') }
                )
            ),
        },
        {
            weight: 5,
            arbitrary: entry(
                'prefixItems',
                fc.oneof({ weight: 8, arbitrary: schemas }, { weight: 1, arbitrary: schema })
            ),
        },
        { weight: 2, arbitrary: entry('additionalItems', schema) },
        { weight: 4, arbitrary: entry('minItems', countArbitrary) },
        { weight: 3, arbitrary: entry('maxItems', countArbitrary) },
        { weight: 2, arbitrary: entry('uniqueItems', fc.constantFrom<Json>(true, false, 'a')) },
        { weight: 2, arbitrary: entry('contains', schema) },
        { weight: 1, arbitrary: entry('minContains', countArbitrary) },
        { weight: 1, arbitrary: entry('maxContains', countArbitrary) },
        { weight: 1, arbitrary: entry('unevaluatedItems', schema) },
        // Object
        {
            weight: 14,
            arbitrary: entry(
                'properties',
                fc.oneof(
                    { weight: 20, arbitrary: properties },
                    { weight: 1, arbitrary: fc.constant<Json>([]) }
                )
            ),
        },
        {
            weight: 8,
            arbitrary: entry(
                'required',
                fc.oneof(
                    { weight: 20, arbitrary: fc.array(keyArbitrary, { maxLength: 3 }) },
                    { weight: 1, arbitrary: fc.constantFrom<Json>('a', [1], [], ['a', 'a']) }
                )
            ),
        },
        { weight: 6, arbitrary: entry('additionalProperties', schema) },
        {
            weight: 3,
            arbitrary: entry(
                'patternProperties',
                fc.oneof(
                    {
                        weight: 20,
                        arbitrary: fc
                            .array(
                                fc.tuple(
                                    patternArbitrary.filter(pattern => typeof pattern === 'string'),
                                    schema
                                ),
                                { maxLength: 2 }
                            )
                            .map(fromEntries),
                    },
                    { weight: 1, arbitrary: fc.constant<Json>(true) }
                )
            ),
        },
        { weight: 2, arbitrary: entry('propertyNames', schema) },
        { weight: 2, arbitrary: entry('minProperties', countArbitrary) },
        { weight: 2, arbitrary: entry('maxProperties', countArbitrary) },
        {
            weight: 2,
            arbitrary: entry(
                'dependentRequired',
                fc.oneof(
                    {
                        weight: 10,
                        arbitrary: fc
                            .array(
                                fc.tuple(keyArbitrary, fc.array(keyArbitrary, { maxLength: 2 })),
                                { maxLength: 2 }
                            )
                            .map(fromEntries),
                    },
                    { weight: 1, arbitrary: fc.constant<Json>([]) }
                )
            ),
        },
        { weight: 2, arbitrary: entry('dependentSchemas', properties) },
        {
            weight: 1,
            arbitrary: entry(
                'dependencies',
                fc
                    .array(
                        fc.tuple(
                            keyArbitrary,
                            fc.oneof(schema, fc.array(keyArbitrary, { maxLength: 2 }))
                        ),
                        { maxLength: 2 }
                    )
                    .map(fromEntries)
            ),
        },
        { weight: 1, arbitrary: entry('unevaluatedProperties', schema) },
        // Composition
        {
            weight: 6,
            arbitrary: entry(
                'anyOf',
                fc.oneof(
                    { weight: 20, arbitrary: schemas },
                    { weight: 1, arbitrary: fc.constant<Json>({}) }
                )
            ),
        },
        { weight: 5, arbitrary: entry('oneOf', schemas) },
        { weight: 5, arbitrary: entry('allOf', schemas) },
        { weight: 2, arbitrary: entry('not', schema) },
        { weight: 2, arbitrary: entry('if', schema) },
        { weight: 2, arbitrary: entry('then', schema) },
        { weight: 2, arbitrary: entry('else', schema) },
        // References
        { weight: 8, arbitrary: entry('$ref', refArbitrary) },
        {
            weight: 1,
            arbitrary: entry(
                '$id',
                fc.constantFrom<Json>(
                    'a.json',
                    'b.json',
                    'https://example.test/c',
                    'a.json#b',
                    'https://[',
                    1
                )
            ),
        },
        { weight: 1, arbitrary: entry('$anchor', fc.constantFrom<Json>('a', 'node', '1a', 1)) },
        { weight: 1, arbitrary: entry('$dynamicAnchor', fc.constantFrom<Json>('node')) },
        { weight: 1, arbitrary: entry('$dynamicRef', fc.constantFrom<Json>('#node')) },
        { weight: 1, arbitrary: entry('$recursiveRef', fc.constantFrom<Json>('#')) },
        // Annotations
        { weight: 2, arbitrary: entry('title', fc.constantFrom<Json>('A title', '*/', 1)) },
        {
            weight: 2,
            arbitrary: entry(
                'description',
                fc.constantFrom<Json>('Some */ text', '@param x', 'line\nbreak')
            ),
        },
        { weight: 2, arbitrary: entry('default', smallJson) },
        { weight: 1, arbitrary: entry('examples', fc.array(smallJson, { maxLength: 2 })) },
        { weight: 1, arbitrary: entry('deprecated', fc.constantFrom<Json>(true, false, 'yes')) },
        { weight: 1, arbitrary: entry('readOnly', fc.constantFrom<Json>(true, false)) },
        { weight: 1, arbitrary: entry('$comment', fc.constant<Json>('comment')) },
        // OpenAPI
        { weight: 3, arbitrary: entry('nullable', fc.constantFrom<Json>(true, false, 'yes')) },
        { weight: 1, arbitrary: entry('example', smallJson) },
        {
            weight: 1,
            arbitrary: entry(
                'discriminator',
                fc
                    .record({ propertyName: keyArbitrary }, { requiredKeys: [] })
                    .map(record => ({ ...record }))
            ),
        },
        // Unknown
        { weight: 1, arbitrary: entry('foo', smallJson) }
    );
    return fc.uniqueArray(keyword, { maxLength: 4, selector: ([name]) => name });
};

/**
 * A schema: usually an object of keywords, sometimes `true`, `false`, or not a schema at all.
 */
const schemaArbitrary = fc.letrec<{ schema: Json }>(tie => ({
    schema: fc.oneof(
        { depthSize: 'small', maxDepth: 4, withCrossShrink: true },
        { weight: 10, arbitrary: fc.constantFrom<Json>(true, false, {}) },
        { weight: 60, arbitrary: keywordEntries(tie('schema')).map(fromEntries) },
        { weight: 1, arbitrary: fc.constantFrom<Json>('string', [], null, 1) }
    ),
})).schema;

const dialects = [
    'https://json-schema.org/draft/2020-12/schema',
    'https://json-schema.org/draft-07/schema#',
    'https://json-schema.org/draft-04/schema#',
    'https://json-schema.org/draft/2019-09/schema',
    'https://example.test/unknown',
] as const;

/**
 * A root schema: a schema, optionally with definitions (`$defs`, or draft 7's `definitions`) and a `$schema`.
 */
export const rootSchemaArbitrary: fc.Arbitrary<Json> = fc
    .tuple(
        schemaArbitrary,
        fc.option(
            fc.array(fc.tuple(keyArbitrary, schemaArbitrary), { maxLength: 3 }).map(fromEntries),
            { freq: 2 }
        ),
        fc.option(
            fc.array(fc.tuple(keyArbitrary, schemaArbitrary), { maxLength: 2 }).map(fromEntries),
            { freq: 8 }
        ),
        fc.option(fc.constantFrom(...dialects), { freq: 4 })
    )
    // eslint-disable-next-line sonarjs/function-return-type -- A JSON value is any of its kinds
    .map(([schema, defs, definitions, dialect]) => {
        if (typeof schema !== 'object' || schema === null || Array.isArray(schema)) {
            return schema;
        }
        const extra: [string, Json][] = [];
        if (defs !== null) {
            extra.push(['$defs', defs]);
        }
        if (definitions !== null) {
            extra.push(['definitions', definitions]);
        }
        if (dialect !== null) {
            extra.push(['$schema', dialect]);
        }
        return fromEntries([...Object.entries(schema as Record<string, Json>), ...extra]);
    });

/**
 * An OpenAPI document: component schemas, and a few operations whose parameters, request bodies and responses refer to
 * them or hold their own schemas.
 */
export const openApiDocumentArbitrary: fc.Arbitrary<Json> = fc
    .tuple(
        fc.constantFrom('3.0.3', '3.1.0', '3.1.1', '3.2.0', '2.0'),
        fc.array(fc.tuple(keyArbitrary, schemaArbitrary), { maxLength: 3 }).map(fromEntries),
        fc.array(
            fc.tuple(
                fc.constantFrom('/a', '/b', '/a/{id}', '/a b'),
                fc.constantFrom('get', 'post', 'put', 'delete'),
                fc.option(fc.constantFrom('getA', 'x', '', '1', 'get-a')),
                fc.option(schemaArbitrary),
                fc.option(
                    fc.tuple(fc.constantFrom('200', '404', '4XX', 'default'), schemaArbitrary)
                ),
                fc.option(
                    fc.tuple(
                        fc.constantFrom('query', 'path', 'header', 'cookie', 'body'),
                        schemaArbitrary
                    )
                )
            ),
            { maxLength: 2 }
        )
    )
    .map(([version, schemas, operations]) => {
        const paths: Record<string, Record<string, Json>> = {};
        for (const [path, method, operationId, body, response, parameter] of operations) {
            const operation: Record<string, Json> = {};
            if (operationId !== null) {
                operation.operationId = operationId;
            }
            if (body !== null) {
                operation.requestBody = { content: { 'application/json': { schema: body } } };
            }
            if (response !== null) {
                operation.responses = {
                    [response[0]]: {
                        description: 'A response',
                        content: { 'application/json': { schema: response[1] } },
                    },
                };
            }
            if (parameter !== null) {
                operation.parameters = [
                    {
                        name: 'id',
                        in: parameter[0],
                        required: parameter[0] === 'path',
                        schema: parameter[1],
                    },
                ];
            }
            paths[path] = { ...paths[path], [method]: operation };
        }
        return {
            openapi: version,
            info: { title: 'API', version: '1.0.0' },
            components: { schemas },
            paths,
        };
    });

/**
 * One case of the differential test: a schema or document, and the options both implementations read it with.
 */
export interface GenerateCase {
    readonly schema: Json;
    readonly openApi30: boolean;
    readonly strict: boolean;
}

export const generateCaseArbitrary: fc.Arbitrary<GenerateCase> = fc.record({
    schema: fc.oneof(
        { weight: 6, arbitrary: rootSchemaArbitrary },
        { weight: 1, arbitrary: openApiDocumentArbitrary }
    ),
    openApi30: fc.boolean(),
    strict: fc.boolean(),
});
