/**
 * Value of the JSON Schema `type` keyword.
 */
export type JsonType = 'array' | 'boolean' | 'integer' | 'null' | 'number' | 'object' | 'string';

export const jsonTypes: ReadonlySet<unknown> = new Set<JsonType>([
    'array',
    'boolean',
    'integer',
    'null',
    'number',
    'object',
    'string',
]);

/**
 * A type with keywords of its own. `integer` shares those of `number`.
 */
export type TypeFamily = 'array' | 'number' | 'object' | 'string';

/**
 * Keywords that only apply to values of some types, e.g. `maxLength` only constrains strings.
 */
export const typeKeywords: ReadonlyMap<string, readonly TypeFamily[]> = new Map<
    string,
    readonly TypeFamily[]
>([
    // JSON Schema's own formats are of strings, and OpenAPI's `int32`, `int64`, `float` and `double` of numbers:
    // https://spec.openapis.org/oas/v3.1.0#data-types
    ['format', ['string', 'number']],
    // String
    ['contentEncoding', ['string']],
    ['contentMediaType', ['string']],
    ['contentSchema', ['string']],
    ['maxLength', ['string']],
    ['minLength', ['string']],
    ['pattern', ['string']],
    // Number
    ['exclusiveMaximum', ['number']],
    ['exclusiveMinimum', ['number']],
    ['maximum', ['number']],
    ['minimum', ['number']],
    ['multipleOf', ['number']],
    // Object
    ['additionalProperties', ['object']],
    ['dependencies', ['object']],
    ['dependentRequired', ['object']],
    ['dependentSchemas', ['object']],
    ['maxProperties', ['object']],
    ['minProperties', ['object']],
    ['patternProperties', ['object']],
    ['properties', ['object']],
    ['propertyNames', ['object']],
    ['required', ['object']],
    ['unevaluatedProperties', ['object']],
    // Array
    ['additionalItems', ['array']],
    ['contains', ['array']],
    ['items', ['array']],
    ['maxContains', ['array']],
    ['maxItems', ['array']],
    ['minContains', ['array']],
    ['minItems', ['array']],
    ['prefixItems', ['array']],
    ['unevaluatedItems', ['array']],
    ['uniqueItems', ['array']],
]);

/**
 * Keywords that apply to values of any type.
 */
export const genericKeywords: ReadonlySet<string> = new Set([
    // Core
    '$anchor',
    '$comment',
    '$defs',
    '$dynamicAnchor',
    '$id',
    '$recursiveAnchor',
    '$ref',
    '$schema',
    '$vocabulary',
    'definitions',
    // Annotations
    'default',
    'deprecated',
    'description',
    'examples',
    'readOnly',
    'title',
    'writeOnly',
    // Validation
    'const',
    'enum',
    'type',
    // Composition
    'allOf',
    'anyOf',
    'else',
    'if',
    'not',
    'oneOf',
    'then',
]);

/**
 * Keywords whose effect genever can't generate types for. They always fail, even outside strict mode,
 * as ignoring them would loosen the type.
 */
export const unsupportedKeywords: ReadonlySet<string> = new Set(['$dynamicRef', '$recursiveRef']);

/**
 * Keywords JSON Schema added in 2019-09 and 2020-12 that change the type (or that strict mode checks), which drafts
 * before them and OpenAPI 3.0 (based on draft-04) don't have. Their validators ignore them, as Ajv's draft-07
 * vocabularies do, so genever does too:
 * https://github.com/ajv-validator/ajv/blob/0fba0b8e649909613cfce0999b149cd08f4a4987/lib/vocabularies/draft7.ts#L8-L15.
 * The keywords draft-06 and draft-07 added stay known in older drafts, as Ajv's applicator and validation vocabularies
 * apply them in every draft.
 */
export const newerKeywords: ReadonlySet<string> = new Set([
    'dependentRequired',
    'dependentSchemas',
    'maxContains',
    'minContains',
    'prefixItems',
    'unevaluatedItems',
    'unevaluatedProperties',
]);

/**
 * Keywords strict mode allows beside a `$ref` in a dialect that ignores them (drafts before 2019-09 and OpenAPI 3.0):
 * annotations, and keywords that name the schema or hold others rather than constrain the value. Ignoring them doesn't
 * change the type, while any other keyword beside the `$ref` looks like it constrains the value, and doesn't.
 */
export const besideRefKeywords: ReadonlySet<string> = new Set([
    '$anchor',
    '$comment',
    '$defs',
    '$id',
    '$schema',
    'default',
    'definitions',
    'deprecated',
    'description',
    'example',
    'examples',
    'externalDocs',
    'id',
    'readOnly',
    'title',
    'writeOnly',
    'xml',
]);

/**
 * Keywords OpenAPI (3.0 and 3.1) adds to its schemas. None of them change the type.
 */
export const openApiKeywords: ReadonlySet<string> = new Set([
    'discriminator',
    'example',
    'externalDocs',
    'xml',
]);

/**
 * Keywords only OpenAPI 3.0 has.
 */
export const openApi30Keywords: ReadonlySet<string> = new Set(['nullable']);

/**
 * Which flavor of JSON Schema a schema is written in.
 * OpenAPI 3.0 has its own (e.g. `nullable`), and OpenAPI 3.1 uses 2020-12 with a few extra keywords.
 */
export type Dialect = 'draft-2020-12' | 'openapi-3.0' | 'openapi-3.1';
