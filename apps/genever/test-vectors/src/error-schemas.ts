/**
 * A schema genever must reject, and the JSON Pointer to the schema or keyword at fault.
 */
export interface ErrorCase {
    readonly schema: unknown;
    /**
     * Read the schema as OpenAPI 3.0, or turn off strict mode. Both default to `false`, as genever's own options do
     * for OpenAPI 3.0, and unlike strict mode, which genever turns on by default.
     */
    readonly options?: { readonly openApi30?: boolean; readonly strict?: boolean };
    readonly pointer: string;
}

/**
 * An OpenAPI 3.1 document with paths, and other components.
 *
 * @param paths - path items, by path
 * @param components - other objects the paths refer to, by kind
 * @returns a document of version 3.1.0, with an `info`
 */
const openApiDocument = (paths: unknown, components: Record<string, unknown> = {}): unknown => ({
    openapi: '3.1.0',
    info: { title: 'API', version: '1.0.0' },
    paths,
    components,
});

/**
 * Schemas that are not valid JSON Schema.
 */
export const invalidSchemas: Readonly<Record<string, ErrorCase>> = {
    'schema is not an object': { schema: { type: 'array', items: 'string' }, pointer: '#/items' },
    'schema is an array': { schema: [], pointer: '#' },
    'type is empty': { schema: { type: [] }, pointer: '#/type' },
    'type is unknown': { schema: { type: 'date' }, pointer: '#/type' },
    'enum is not an array': { schema: { enum: 'a' }, pointer: '#/enum' },
    'allOf is empty': { schema: { allOf: [] }, pointer: '#/allOf' },
    'anyOf is not an array': { schema: { anyOf: {} }, pointer: '#/anyOf' },
    'properties is not an object': {
        schema: { type: 'object', properties: [] },
        pointer: '#/properties',
    },
    'required is not strings': { schema: { type: 'object', required: [1] }, pointer: '#/required' },
    'required is not an array': {
        schema: { type: 'object', required: 'a' },
        pointer: '#/required',
    },
    'patternProperties is not an object': {
        schema: { type: 'object', patternProperties: true },
        pointer: '#/patternProperties',
    },
    'pattern is not a string': { schema: { type: 'string', pattern: 1 }, pointer: '#/pattern' },
    'pattern is not a regular expression': {
        schema: { type: 'string', pattern: '(' },
        pointer: '#/pattern',
    },
    // ECMAScript has modifier groups, `(?i:a)`, but not flags for the rest of the pattern
    'pattern sets flags for the rest': {
        schema: { type: 'string', pattern: '(?i)a' },
        pointer: '#/pattern',
    },
    'property pattern is not a regular expression': {
        schema: { type: 'object', patternProperties: { '(': true } },
        pointer: '#/patternProperties/(',
    },
    'minItems is negative': { schema: { type: 'array', minItems: -1 }, pointer: '#/minItems' },
    'minItems is not an integer': {
        schema: { type: 'array', minItems: 1.5 },
        pointer: '#/minItems',
    },
    '$ref is not a string': { schema: { $ref: 1 }, pointer: '#/$ref' },
    '$ref does not resolve': { schema: { $ref: '#/$defs/Missing' }, pointer: '#/$ref' },
    '$ref through a primitive': {
        schema: { $ref: '#/type/foo', type: 'string' },
        pointer: '#/$ref',
    },
    '$ref is not encoded': { schema: { $ref: '#/%E0%A4%A' }, pointer: '#/$ref' },
    '$ref is not a URI': { schema: { $ref: 'https://[' }, pointer: '#/$ref' },
    '$ref names a missing anchor': { schema: { $ref: '#missing' }, pointer: '#/$ref' },
    '$id is not a string': { schema: { $id: 1 }, pointer: '#/$id' },
    '$id has a fragment': {
        schema: { $defs: { A: { $id: 'a.json#b' } } },
        pointer: '#/$defs/A/$id',
    },
    '$id is not a URI': {
        schema: { $defs: { A: { $id: 'https://[' } } },
        pointer: '#/$defs/A/$id',
    },
    '$id declared twice': {
        schema: { $defs: { A: { $id: 'a.json' }, B: { $id: 'a.json' } } },
        pointer: '#/$defs/B/$id',
    },
    'anchor declared twice': {
        schema: { $defs: { A: { $anchor: 'a' }, B: { $anchor: 'a' } } },
        pointer: '#/$defs/B/$anchor',
    },
    'anchor is not a name': {
        schema: { $defs: { A: { $anchor: '1a' } } },
        pointer: '#/$defs/A/$anchor',
    },
    'anchor is not a string': {
        schema: { $defs: { A: { $anchor: 1 } } },
        pointer: '#/$defs/A/$anchor',
    },
    '$defs is not an object': { schema: { $defs: [] }, pointer: '#/$defs' },
    'dependentRequired is not an object': {
        schema: { type: 'object', dependentRequired: [] },
        pointer: '#/dependentRequired',
    },
    'nullable is not a boolean': {
        options: { openApi30: true },
        schema: { type: 'string', nullable: 'yes' },
        pointer: '#/nullable',
    },
    'minLength is not an integer': {
        schema: { type: 'string', minLength: 'a' },
        pointer: '#/minLength',
    },
    'maxItems is negative': { schema: { type: 'array', maxItems: -1 }, pointer: '#/maxItems' },
    'minimum is not a number': { schema: { type: 'number', minimum: '1' }, pointer: '#/minimum' },
    'exclusiveMaximum is not a number or boolean': {
        options: { openApi30: true },
        schema: { type: 'number', exclusiveMaximum: '1' },
        pointer: '#/exclusiveMaximum',
    },
    'paths is not an object': { schema: openApiDocument([]), pointer: '#/paths' },
    'path item is not an object': { schema: openApiDocument({ '/a': 1 }), pointer: '#/paths/~1a' },
    'operation is not an object': {
        schema: openApiDocument({ '/a': { get: 1 } }),
        pointer: '#/paths/~1a/get',
    },
    'parameters is not an array': {
        schema: openApiDocument({ '/a': { get: { parameters: {} } } }),
        pointer: '#/paths/~1a/get/parameters',
    },
    'parameter without a location': {
        schema: openApiDocument({ '/a': { get: { parameters: [{ name: 'a', in: 'body' }] } } }),
        pointer: '#/paths/~1a/get/parameters/0',
    },
    'parameter content is not an object': {
        schema: openApiDocument({
            '/a': { get: { parameters: [{ name: 'a', in: 'query', content: [] }] } },
        }),
        pointer: '#/paths/~1a/get/parameters/0/content',
    },
    'reference object to something not an object': {
        schema: openApiDocument(
            { '/a': { parameters: [{ $ref: '#/components/parameters/P' }] } },
            { parameters: { P: 1 } }
        ),
        pointer: '#/components/parameters/P',
    },
    'reference objects only referring to each other': {
        schema: openApiDocument(
            { '/a': { $ref: '#/components/pathItems/A' } },
            {
                pathItems: {
                    A: { $ref: '#/components/pathItems/B' },
                    B: { $ref: '#/components/pathItems/A' },
                },
            }
        ),
        pointer: '#/paths/~1a/$ref',
    },
    'reference object that does not resolve': {
        schema: openApiDocument({
            '/a': { get: { parameters: [{ $ref: '#/components/parameters/None' }] } },
        }),
        pointer: '#/paths/~1a/get/parameters/0/$ref',
    },
    'request body is not an object': {
        schema: openApiDocument({ '/a': { post: { requestBody: 1 } } }),
        pointer: '#/paths/~1a/post/requestBody',
    },
    'response is not an object': {
        schema: openApiDocument({ '/a': { get: { responses: { 200: 1 } } } }),
        pointer: '#/paths/~1a/get/responses/200',
    },
    'header is not an object': {
        schema: openApiDocument({
            '/a': { get: { responses: { 200: { headers: { 'X-A': 1 } } } } },
        }),
        pointer: '#/paths/~1a/get/responses/200/headers/X-A',
    },
    'operationId used twice': {
        schema: openApiDocument({
            '/a': { get: { operationId: 'x' } },
            '/b': { get: { operationId: 'x' } },
        }),
        pointer: '#/paths/~1b/get/operationId',
    },
    'request body content is not an object': {
        schema: openApiDocument({ '/a': { post: { requestBody: { content: [] } } } }),
        pointer: '#/paths/~1a/post/requestBody/content',
    },
    'responses is not an object': {
        schema: openApiDocument({ '/a': { get: { responses: [] } } }),
        pointer: '#/paths/~1a/get/responses',
    },
    'media type is not an object': {
        schema: openApiDocument({
            '/a': { get: { responses: { 200: { content: { 'application/json': 1 } } } } },
        }),
        pointer: '#/paths/~1a/get/responses/200/content/application~1json',
    },
    'response headers is not an object': {
        schema: openApiDocument({ '/a': { get: { responses: { 200: { headers: [] } } } } }),
        pointer: '#/paths/~1a/get/responses/200/headers',
    },
    // Each key of a pointer has `~` and `/` escaped, then is percent-encoded as a URI fragment (RFC 6901 §6)
    'property key with / and ~': {
        schema: { type: 'object', properties: { 'a/b~c': { type: 'date' } } },
        pointer: '#/properties/a~1b~0c/type',
    },
    'property key that is empty': {
        schema: { type: 'object', properties: { '': { type: 'date' } } },
        pointer: '#/properties//type',
    },
    'property key that is percent-encoded': {
        schema: { type: 'object', properties: { 'a b%é"#[]': { type: 'date' } } },
        pointer: '#/properties/a%20b%25%C3%A9%22%23%5B%5D/type',
    },
    'property key of characters a fragment holds': {
        schema: { type: 'object', properties: { "-._~!$&'()*+,;=:@?": { type: 'date' } } },
        pointer: "#/properties/-._~0!$&'()*+,;=:@?/type",
    },
    'path with characters to percent-encode': {
        schema: openApiDocument({ '/a b/{id}': 1 }),
        pointer: '#/paths/~1a%20b~1%7Bid%7D',
    },
    // Of several mistakes, the first in the UTF-16 code unit order of the keys is reported (RFC 8785 §3.2.3), not the
    // first written, or the first in a JavaScript object, which puts integer-like keys first
    'properties in code unit order': {
        schema: { type: 'object', properties: { b: { type: 'date' }, a: { type: 'date' } } },
        pointer: '#/properties/a/type',
    },
    'integer-like properties in code unit order': {
        schema: {
            type: 'object',
            properties: {
                b: { type: 'date' },
                9: { type: 'date' },
                10: { type: 'date' },
                1: { type: 'string' },
            },
        },
        pointer: '#/properties/10/type',
    },
    'astral property before U+FF5E, in code unit order': {
        schema: {
            type: 'object',
            properties: { '\u{FF5E}': { type: 'date' }, '\u{1F600}': { type: 'date' } },
        },
        pointer: '#/properties/%F0%9F%98%80/type',
    },
    '$defs in code unit order': {
        schema: { $defs: { b: { type: 'date' }, 10: { type: 'date' }, 9: { type: 'date' } } },
        pointer: '#/$defs/10/type',
    },
    '$id declared twice, in code unit order': {
        schema: { $defs: { B: { $id: 'a.json' }, A: { $id: 'a.json' } } },
        pointer: '#/$defs/B/$id',
    },
    'patternProperties in code unit order': {
        schema: { type: 'object', patternProperties: { 'b(': true, 'a(': true } },
        pointer: '#/patternProperties/a(',
    },
    'dependentSchemas in code unit order': {
        schema: {
            type: 'object',
            dependentSchemas: { b: { type: 'date' }, a: { type: 'date' } },
        },
        pointer: '#/dependentSchemas/a/type',
    },
    'paths in code unit order': {
        schema: openApiDocument({ '/b': 1, '/a': 1 }),
        pointer: '#/paths/~1a',
    },
    'operationId used twice, in code unit order': {
        schema: openApiDocument({
            '/b': { get: { operationId: 'x' } },
            '/a': { get: { operationId: 'x' } },
        }),
        pointer: '#/paths/~1b/get/operationId',
    },
    'responses in code unit order': {
        schema: openApiDocument({ '/a': { get: { responses: { default: 1, '4XX': 1 } } } }),
        pointer: '#/paths/~1a/get/responses/4XX',
    },
    'content in code unit order': {
        schema: openApiDocument({
            '/a': {
                post: { requestBody: { content: { 'text/plain': 1, 'application/json': 1 } } },
            },
        }),
        pointer: '#/paths/~1a/post/requestBody/content/application~1json',
    },
    'component schemas in code unit order': {
        schema: openApiDocument({}, { schemas: { B: { type: 'date' }, A: { type: 'date' } } }),
        pointer: '#/components/schemas/A/type',
    },
    // The reference of a parameter's schema is followed first, for its default, before the responses
    'parameter schema reference, before responses': {
        schema: openApiDocument(
            {
                '/a': {
                    get: {
                        parameters: [
                            { name: 'a', in: 'query', schema: { $ref: '#/components/schemas/A' } },
                        ],
                        responses: { 200: { headers: [] } },
                    },
                },
            },
            { schemas: { A: { $ref: 1 } } }
        ),
        pointer: '#/components/schemas/A/$ref',
    },
};

/**
 * Valid schemas strict mode rejects as most likely a mistake. Each is accepted with strict mode off.
 */
export const strictSchemas: Readonly<Record<string, ErrorCase>> = {
    'unknown keyword': { schema: { type: 'string', foo: 1 }, pointer: '#/foo' },
    '$ref through definitions of only $id and $ref back to itself': {
        schema: {
            $ref: 'a.json',
            $defs: { A: { $id: 'a.json', $ref: 'b.json' }, B: { $id: 'b.json', $ref: 'a.json' } },
        },
        pointer: '#/$defs/B/$ref',
    },
    // The root of an OpenAPI document isn't a schema, so read as one, its members are unknown keywords
    '$ref to the root of an OpenAPI document': {
        schema: openApiDocument({}, { schemas: { A: { $ref: '#' } } }),
        pointer: '#/components',
    },
    'unknown keywords in code unit order': {
        schema: { type: 'string', foo: 1, bar: 1 },
        pointer: '#/bar',
    },
    // Draft-07 has no `unevaluatedProperties`, which Ajv's draft-07 validator ignores
    'keyword draft-07 lacks': {
        schema: {
            $schema: 'http://json-schema.org/draft-07/schema#',
            type: 'object',
            properties: { a: { type: 'string' } },
            unevaluatedProperties: false,
            minProperties: 2,
        },
        pointer: '#/unevaluatedProperties',
    },
    'keyword OpenAPI 3.0 lacks': {
        schema: { type: 'array', prefixItems: [{ type: 'string' }] },
        options: { openApi30: true },
        pointer: '#/prefixItems',
    },
    // Draft-07 ignores the keywords beside a `$ref`, so `maxLength` doesn't apply
    'keyword beside $ref in draft-07': {
        schema: {
            $schema: 'http://json-schema.org/draft-07/schema#',
            type: 'object',
            properties: { a: { $ref: '#/definitions/S', title: 'A', maxLength: 2 } },
            definitions: { S: { type: 'string' } },
        },
        pointer: '#/properties/a/maxLength',
    },
    'discriminator mapping in code unit order': {
        schema: openApiDocument(
            {},
            {
                schemas: {
                    Pet: {
                        type: 'object',
                        properties: { kind: { type: 'string' } },
                        required: ['kind'],
                        discriminator: {
                            propertyName: 'kind',
                            mapping: { b: 'Missing', a: 'Missing' },
                        },
                    },
                },
            }
        ),
        pointer: '#/components/schemas/Pet/discriminator/mapping/a',
    },
    'OpenAPI 3.0 keyword': { schema: { type: 'string', nullable: true }, pointer: '#/nullable' },
    'type keyword without a type': { schema: { maxLength: 1 }, pointer: '#/maxLength' },
    'keyword for another type': {
        schema: { type: 'number', maxLength: 1 },
        pointer: '#/maxLength',
    },
    'required property not declared': {
        schema: { type: 'object', properties: { a: true }, required: ['b'] },
        pointer: '#/required',
    },
    'required property a $ref beside it does not declare': {
        schema: {
            $ref: '#/$defs/Base',
            required: ['b'],
            $defs: { Base: { type: 'object', properties: { a: true } } },
        },
        pointer: '#/required',
    },
    'required property only a not declares': {
        schema: { type: 'object', not: { properties: { b: {} } }, required: ['b'] },
        pointer: '#/required',
    },
    // The pattern is never read where `patternProperties` doesn't apply
    'required property only a pattern no dialect reads declares': {
        schema: {
            type: 'object',
            required: ['b'],
            anyOf: [{ type: 'array', patternProperties: { '(': true } }],
        },
        pointer: '#/required',
    },
    'format of a type without formats': {
        schema: { type: 'boolean', format: 'int64' },
        pointer: '#/format',
    },
    // An `enum` lists every value, null too (https://github.com/OAI/OpenAPI-Specification/blob/3.0.3/proposals/003_Clarify-Nullable.md)
    'nullable beside an enum without null': {
        options: { openApi30: true },
        schema: { type: 'string', nullable: true, enum: ['a'] },
        pointer: '#/nullable',
    },
    'enum of null that is not nullable': {
        options: { openApi30: true },
        schema: { type: 'string', enum: ['a', null] },
        pointer: '#',
    },
    'then without if': { schema: { type: 'string', then: { maxLength: 1 } }, pointer: '#/then' },
    'else without if': { schema: { type: 'string', else: { maxLength: 1 } }, pointer: '#/else' },
    'enum value of another type': { schema: { type: 'string', enum: ['a', 1] }, pointer: '#' },
    'const of another type': { schema: { type: 'integer', const: 1.5 }, pointer: '#' },
    'minLength greater than maxLength': {
        schema: { type: 'string', minLength: 3, maxLength: 2 },
        pointer: '#',
    },
    'minimum greater than maximum': {
        schema: { type: 'number', minimum: 3, maximum: 2 },
        pointer: '#',
    },
    'minItems greater than maxItems': {
        schema: { type: 'array', minItems: 3, maxItems: 2 },
        pointer: '#',
    },
    'maxItems less than prefixItems': {
        schema: { type: 'array', prefixItems: [true, true], maxItems: 1 },
        pointer: '#',
    },
    'required property that is never valid': {
        schema: { type: 'object', properties: { a: false }, required: ['a'] },
        pointer: '#',
    },
    // JSON Schema defines `false` to behave the same as `{ "not": {} }`, so each closes the object
    'minProperties more than additionalProperties of never allows': {
        schema: {
            type: 'object',
            properties: { a: {} },
            additionalProperties: { not: {} },
            minProperties: 2,
        },
        pointer: '#',
    },
    'minProperties more than unevaluatedProperties false allows': {
        schema: {
            type: 'object',
            properties: { a: {} },
            unevaluatedProperties: false,
            minProperties: 2,
        },
        pointer: '#',
    },
    'minProperties more than unevaluatedProperties of never allows': {
        schema: { type: 'object', unevaluatedProperties: { not: true }, minProperties: 1 },
        pointer: '#',
    },
    // A closed object rejects a key only a dependent names, so the property that requires it is never present
    'dependentRequired of a key the closed object rejects': {
        schema: {
            type: 'object',
            properties: { a: { type: 'string' } },
            additionalProperties: false,
            dependentRequired: { a: ['b'] },
        },
        pointer: '#/dependentRequired/a',
    },
    'dependentSchemas requiring a key the closed object rejects': {
        schema: {
            type: 'object',
            properties: { a: {} },
            dependentSchemas: { a: { properties: { b: {} }, required: ['b'] } },
            additionalProperties: false,
        },
        pointer: '#/dependentSchemas/a',
    },
    // `additionalProperties` reads only the `properties` beside it, so it rejects a key another part requires
    'required property a closed allOf member rejects': {
        schema: {
            type: 'object',
            allOf: [
                { properties: { a: {} }, additionalProperties: false },
                { properties: { b: {} }, required: ['b'] },
            ],
        },
        pointer: '#',
    },
    'required property of an allOf member the closed object rejects': {
        schema: {
            type: 'object',
            properties: { a: {} },
            additionalProperties: false,
            allOf: [{ properties: { b: {} }, required: ['b'] }],
        },
        pointer: '#',
    },
    'dependents of a closed object in code unit order': {
        schema: {
            type: 'object',
            properties: { a: {}, c: {} },
            dependentRequired: { c: ['x'], a: ['y'] },
            unevaluatedProperties: false,
        },
        pointer: '#/dependentRequired/a',
    },
    // Whether the object is closed is known once its other keys are read
    'propertyNames, before minProperties of a closed object': {
        schema: {
            type: 'object',
            additionalProperties: false,
            propertyNames: { foo: 1 },
            minProperties: 1,
        },
        pointer: '#/propertyNames/foo',
    },
    // Operations are read before the component schemas
    'parameter schema, before components': {
        schema: openApiDocument(
            {
                '/a': {
                    get: {
                        parameters: [
                            { name: 'a', in: 'query', schema: { type: 'string', foo: 1 } },
                        ],
                    },
                },
            },
            { schemas: { A: { type: 'string', foo: 1 } } }
        ),
        pointer: '#/paths/~1a/get/parameters/0/schema/foo',
    },
    'response header schema': {
        schema: openApiDocument({
            '/a': {
                get: {
                    responses: {
                        200: { headers: { 'X-A': { schema: { type: 'string', foo: 1 } } } },
                    },
                },
            },
        }),
        pointer: '#/paths/~1a/get/responses/200/headers/X-A/schema/foo',
    },
    'schema of other content than JSON': {
        schema: openApiDocument({
            '/a': {
                post: {
                    requestBody: {
                        content: { 'text/plain': { schema: { type: 'string', foo: 1 } } },
                    },
                },
            },
        }),
        pointer: '#/paths/~1a/post/requestBody/content/text~1plain/schema/foo',
    },
};

/**
 * Valid schemas using a feature genever can't generate types for.
 */
export const unsupportedSchemas: Readonly<Record<string, ErrorCase>> = {
    '$ref to another document': { schema: { $ref: 'other.json#/$defs/A' }, pointer: '#/$ref' },
    '$ref to another document in a definition of only $id and $ref': {
        schema: { $defs: { B: { $id: 'https://example.test/b', $ref: 'other.json' } } },
        pointer: '#/$defs/B/$ref',
    },
    // The root's `$id` resolves once, against the default base URI, to https://genever.invalid/sub/root.json, so
    // `b.json` is https://genever.invalid/sub/b.json, not the definition
    '$ref against a relative root $id': {
        schema: {
            $id: 'sub/root.json',
            $ref: 'b.json',
            $defs: { B: { $id: 'https://genever.invalid/sub/sub/b.json' } },
        },
        pointer: '#/$ref',
    },
    $dynamicRef: {
        options: { strict: false },
        schema: { $dynamicRef: '#node' },
        pointer: '#/$dynamicRef',
    },
};
