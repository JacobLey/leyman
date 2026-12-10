/**
 * A schema Juniper can't build, and values a validator accepts under it.
 */
export interface SampleCase {
    readonly schema: unknown;
    readonly samples: readonly unknown[];
}

/**
 * Schemas whose generated types must hold every one of their samples, which a validator accepts.
 */
export const sampleSchemas: Readonly<Record<string, SampleCase>> = {
    // A key of `propertyNames` that a pattern matches is the pattern's, not `additionalProperties`'
    propertyNameOfPattern: {
        schema: {
            type: 'object',
            patternProperties: { '^x-': { type: 'string' } },
            propertyNames: { enum: ['x-a', 'y'] },
            additionalProperties: { type: 'number' },
        },
        samples: [{}, { 'x-a': 'a' }, { 'x-a': 'a', y: 1 }],
    },
    // A pattern genever can't read as a template may match any key, and the other keys are `additionalProperties`'
    propertyNamesBesideAnyPattern: {
        schema: {
            type: 'object',
            patternProperties: { '[a-z]{2}': { type: 'number' } },
            propertyNames: { pattern: '^x' },
            additionalProperties: { type: 'string' },
        },
        samples: [{ x1: 'a' }, { xa: 1 }, { x1: 'a', xab: 2 }],
    },
    propertyNameOfAnyPattern: {
        schema: {
            type: 'object',
            patternProperties: { '[a-z]{2}': { type: 'number' } },
            propertyNames: { enum: ['x1', 'xy'] },
            additionalProperties: { type: 'string' },
        },
        samples: [{ x1: 'a' }, { x1: 'a', xy: 1 }],
    },
    // `{ "not": {} }` closes the object as `false` does, allowing the keys of its `allOf` members
    unevaluatedPropertiesNotEmpty: {
        schema: {
            type: 'object',
            properties: { a: { type: 'string' } },
            allOf: [{ properties: { b: { type: 'number' } } }],
            unevaluatedProperties: { not: {} },
        },
        samples: [{}, { a: 'a' }, { a: 'a', b: 1 }],
    },
    // A member's pattern evaluates keys the object doesn't declare, so `unevaluatedProperties` allows them
    unevaluatedPropertiesOfMemberPattern: {
        schema: {
            type: 'object',
            properties: { a: { type: 'string' } },
            allOf: [{ patternProperties: { '^b': { type: 'string' } } }],
            unevaluatedProperties: { not: {} },
        },
        samples: [{}, { a: 'a' }, { b: 'b' }, { a: 'a', b: 'b', bc: 'c' }],
    },
    // The keys of `allOf` members count towards `minProperties` of a closed object
    minPropertiesOfUnevaluatedMembers: {
        schema: {
            type: 'object',
            allOf: [{ properties: { a: { type: 'string' }, b: { type: 'number' } } }],
            unevaluatedProperties: false,
            minProperties: 2,
        },
        samples: [{ a: 'a', b: 1 }],
    },
    // A dependent adds no key `additionalProperties: false` rejects (JSON-Schema-Test-Suite's additionalProperties.json)
    dependentSchemasOfClosedObject: {
        schema: {
            properties: { foo2: {} },
            dependentSchemas: { foo2: { properties: { bar: {} } } },
            additionalProperties: false,
        },
        samples: [{}, { foo2: 1 }, { foo2: null }],
    },
    // No item beyond the prefix can be present
    maxItemsOfPrefix: {
        schema: {
            type: 'array',
            prefixItems: [{ type: 'string' }],
            items: { type: 'number' },
            maxItems: 1,
        },
        samples: [[], ['a']],
    },
    maxItemsZero: {
        schema: { type: 'array', items: { type: 'number' }, maxItems: 0 },
        samples: [[]],
    },
    // Draft-07 ignores the keywords beside a `$ref`, which replaces the whole schema
    refSiblingsDraft07: {
        schema: {
            // eslint-disable-next-line unicorn/prefer-https -- Draft-07's own $schema is http
            $schema: 'http://json-schema.org/draft-07/schema#',
            type: 'object',
            properties: {
                closed: {
                    $ref: '#/definitions/Open',
                    properties: { a: { type: 'string' } },
                    additionalProperties: false,
                },
                typed: { $ref: '#/definitions/Number', enum: ['a'] },
            },
            definitions: { Open: { type: 'object' }, Number: { type: 'number' } },
        },
        samples: [{}, { closed: { a: 'a', b: 1 } }, { closed: { a: 1 }, typed: 1 }],
    },
};
