/**
 * A value a validator rejects, which every implementation's types must refuse.
 */
export interface RejectedSample {
    readonly value: unknown;
    /**
     * Why the types of an implementation can't refuse the value, keyed by its language (`ts` or `go`). Its runner
     * checks the types still hold the value instead, so the mark goes once they refuse it.
     */
    readonly acceptedBy?: Readonly<Partial<Record<'go' | 'ts', string>>>;
}

/**
 * A schema Juniper can't build, values a validator accepts under it, and values it rejects.
 */
export interface SampleCase {
    readonly schema: unknown;
    readonly samples: readonly unknown[];
    readonly rejected?: readonly RejectedSample[];
}

/**
 * Schemas whose generated types must hold every one of their samples, which a validator accepts, and refuse every
 * rejected value, which it doesn't.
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
    // `{ "not": {} }` closes the object as `false` does
    additionalPropertiesNotEmpty: {
        schema: {
            type: 'object',
            properties: { a: { type: 'string' } },
            additionalProperties: { not: {} },
        },
        samples: [{}, { a: 'a' }],
        rejected: [{ value: { b: 1 } }, { value: { a: 'a', b: 'b' } }, { value: { a: 1 } }],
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
        rejected: [
            { value: { c: 1 } },
            { value: { a: 'a', b: 1, c: true } },
            { value: { b: 'b' } },
        ],
    },
    // A member's `additionalProperties` reads only the `properties` beside it, so it rejects the other members' keys
    closedAllOfMember: {
        schema: {
            type: 'object',
            allOf: [
                { properties: { a: { type: 'string' } }, additionalProperties: false },
                { properties: { b: { type: 'number' } } },
            ],
        },
        samples: [{}, { a: 'a' }],
        rejected: [{ value: { b: 1 } }, { value: { a: 'a', b: 1 } }],
    },
    // So does the schema's own, of its `allOf` members' keys, and a branch that requires one leaves only the others
    closedBesideMembers: {
        schema: {
            type: 'object',
            properties: { a: { type: 'string' } },
            additionalProperties: false,
            allOf: [{ properties: { b: { type: 'number' } } }],
            anyOf: [
                { properties: { b: { type: 'number' } }, required: ['b'] },
                { required: ['a'] },
            ],
        },
        samples: [{ a: 'a' }],
        rejected: [
            { value: { b: 1 } },
            { value: { a: 'a', b: 1 } },
            {
                value: {},
                acceptedBy: {
                    go: 'A struct has no way to require one property of several, as anyOf may, so its property is optional',
                },
            },
        ],
    },
    // A member that requires a key a closed member rejects leaves no value
    closedMemberRequirement: {
        schema: {
            type: 'object',
            allOf: [
                { properties: { a: { type: 'string' } }, additionalProperties: false },
                { properties: { b: { type: 'number' } }, required: ['b'] },
            ],
        },
        samples: [],
        rejected: [{ value: {} }, { value: { b: 1 } }, { value: { a: 'a', b: 1 } }],
    },
    // A `$ref` to a closed object closes the intersection it is in too
    closedReference: {
        schema: {
            $defs: {
                Closed: {
                    type: 'object',
                    properties: { a: { type: 'string' } },
                    additionalProperties: false,
                },
            },
            type: 'object',
            allOf: [{ $ref: '#/$defs/Closed' }, { properties: { b: { type: 'number' } } }],
        },
        samples: [{}, { a: 'a' }],
        rejected: [{ value: { b: 1 } }, { value: { a: 'a', b: 1 } }],
    },
    // And a closed object beside a `$ref` drops its index signature
    openReferenceBesideClosed: {
        schema: {
            $defs: {
                Open: {
                    type: 'object',
                    properties: { a: { type: 'string' } },
                    additionalProperties: { type: 'number' },
                },
            },
            type: 'object',
            allOf: [
                { $ref: '#/$defs/Open' },
                { properties: { a: { type: 'string' } }, additionalProperties: false },
            ],
        },
        samples: [{}, { a: 'a' }],
        rejected: [{ value: { b: 1 } }, { value: { a: 'a', b: 1 } }],
    },
    // An object with `additionalProperties: true` allows the keys of the closed branches beside it
    openBesideClosedBranches: {
        schema: {
            type: 'object',
            properties: { a: { type: 'boolean' } },
            additionalProperties: true,
            anyOf: [
                {
                    type: 'object',
                    properties: { a: { type: 'boolean' } },
                    additionalProperties: false,
                    required: ['a'],
                },
                {
                    type: 'object',
                    properties: { b: { type: 'string' } },
                    additionalProperties: false,
                },
            ],
        },
        samples: [{}, { a: true }, { b: 'b' }],
        rejected: [{ value: { b: 1 } }, { value: { c: 1 } }, { value: { b: 'b', c: 1 } }],
    },
    // Beside another member too, which may require such a key
    openBesideClosedBranchesInMember: {
        schema: {
            type: 'object',
            allOf: [
                {
                    type: 'object',
                    allOf: [
                        {
                            type: 'object',
                            properties: { a: { type: 'boolean' } },
                            additionalProperties: true,
                        },
                    ],
                    anyOf: [
                        {
                            type: 'object',
                            properties: { a: { type: 'boolean' }, b: { type: 'string' } },
                            additionalProperties: false,
                            required: ['a'],
                        },
                        {
                            type: 'object',
                            properties: { b: { type: 'string' } },
                            additionalProperties: false,
                        },
                    ],
                },
                { type: 'object', properties: { b: { type: 'string' } }, required: ['b'] },
            ],
        },
        samples: [{ b: 'b' }, { a: true, b: 'b' }],
        rejected: [{ value: { b: 1 } }, { value: { b: 'b', c: 1 } }],
    },
    // And the keys a pattern of its matches, though the branches name them
    patternBesideClosedBranches: {
        schema: {
            type: 'object',
            allOf: [
                {
                    type: 'object',
                    properties: { a: { type: 'boolean' } },
                    patternProperties: { '^x-': { type: 'string' } },
                    additionalProperties: false,
                    anyOf: [
                        {
                            type: 'object',
                            properties: { 'x-1': { type: 'string' }, b: {} },
                            additionalProperties: false,
                            required: ['x-1'],
                        },
                        {
                            type: 'object',
                            properties: { a: { type: 'boolean' } },
                            additionalProperties: false,
                        },
                    ],
                },
                { type: 'object', properties: { 'x-1': { type: 'string' }, b: {} } },
            ],
        },
        samples: [{}, { a: true }, { 'x-1': 'x' }],
        rejected: [{ value: { b: 1 } }, { value: { 'x-1': 'x', b: 1 } }, { value: { 'x-1': 1 } }],
    },
    // `unevaluatedProperties` evaluates only the keys of the members it is beside, not those of a schema it is a member of
    unevaluatedInMember: {
        schema: {
            type: 'object',
            properties: { c: {} },
            allOf: [
                {
                    properties: { a: { type: 'string' } },
                    allOf: [{ properties: { b: { type: 'number' } } }],
                    unevaluatedProperties: false,
                },
            ],
        },
        samples: [{}, { a: 'a', b: 1 }],
        rejected: [{ value: { c: 1 } }, { value: { a: 'a', c: 1 } }],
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
    // Nullable types that hold themselves, which a type before them uses: a tree, a chain through another name, and
    // types of only arrays, objects or both
    nullableRecursive: {
        schema: {
            type: 'object',
            properties: {
                category: { $ref: '#/$defs/Category' },
                link: { $ref: '#/$defs/Alias' },
                list: { $ref: '#/$defs/List' },
                map: { $ref: '#/$defs/Map' },
                nested: { $ref: '#/$defs/Nested' },
                mixed: { $ref: '#/$defs/Mixed' },
            },
            $defs: {
                Category: {
                    type: ['object', 'null'],
                    properties: {
                        name: { type: 'string' },
                        parent: { $ref: '#/$defs/Category' },
                        children: { type: 'array', items: { $ref: '#/$defs/Category' } },
                    },
                    required: ['name'],
                },
                Alias: { $ref: '#/$defs/Link' },
                Link: {
                    type: 'object',
                    properties: { next: { anyOf: [{ $ref: '#/$defs/Alias' }, { type: 'null' }] } },
                    required: ['next'],
                },
                List: { type: ['array', 'null'], items: { $ref: '#/$defs/List' } },
                Map: { type: ['object', 'null'], additionalProperties: { $ref: '#/$defs/Map' } },
                Nested: {
                    type: ['array', 'null'],
                    items: { type: 'object', additionalProperties: { $ref: '#/$defs/Nested' } },
                },
                Mixed: { type: ['array', 'string', 'null'], items: { $ref: '#/$defs/Mixed' } },
            },
        },
        samples: [
            {},
            {
                category: null,
                link: { next: null },
                list: null,
                map: null,
                nested: null,
                mixed: null,
            },
            {
                category: {
                    name: 'a',
                    parent: { name: 'b', parent: null },
                    children: [{ name: 'c' }, null],
                },
                link: { next: { next: null } },
                list: [null, [], [[null]]],
                map: { a: null, b: { c: {} } },
                nested: [{ a: null, b: [{}] }],
                mixed: ['a', null, ['b', []]],
            },
        ],
        rejected: [
            { value: { category: { name: 1 } } },
            { value: { list: [1] } },
            { value: { map: { a: [] } } },
        ],
    },
    // Only one branch holds each value: a `null`, a missing key, an item or a literal tells it apart, at any depth
    branchesToldApartWithin: {
        schema: {
            type: 'object',
            properties: {
                nullable: {
                    anyOf: [
                        { type: 'object', properties: { a: { type: 'string' } }, required: ['a'] },
                        { type: 'object', properties: { a: { type: 'null' } }, required: ['a'] },
                    ],
                },
                items: {
                    anyOf: [
                        { type: 'array', items: { type: 'string' } },
                        { type: 'array', items: { type: ['number', 'null'] } },
                    ],
                },
                missing: {
                    anyOf: [
                        {
                            type: 'array',
                            items: {
                                type: 'object',
                                properties: { x: { type: 'number' } },
                                required: ['x'],
                            },
                        },
                        {
                            type: 'array',
                            items: {
                                type: 'object',
                                properties: { y: { type: 'number' } },
                                required: ['y'],
                            },
                        },
                    ],
                },
                tuple: {
                    anyOf: [
                        {
                            type: 'array',
                            prefixItems: [{ type: 'boolean' }],
                            items: { type: 'number' },
                            minItems: 1,
                        },
                        {
                            type: 'array',
                            prefixItems: [{ type: 'null' }],
                            items: false,
                            minItems: 1,
                        },
                    ],
                },
                map: {
                    anyOf: [
                        { type: 'object', additionalProperties: { type: 'boolean' } },
                        { type: 'object', additionalProperties: { type: ['integer', 'null'] } },
                    ],
                },
                literal: {
                    anyOf: [
                        {
                            type: 'object',
                            properties: { size: { enum: ['s', 1, true] }, n: { type: 'number' } },
                            required: ['size'],
                        },
                        {
                            type: 'object',
                            properties: { size: { type: 'string' } },
                            required: ['size'],
                        },
                    ],
                },
            },
        },
        samples: [
            {
                nullable: { a: '' },
                items: [],
                missing: [],
                tuple: [true],
                map: {},
                literal: { size: 's', n: 1 },
            },
            {
                nullable: { a: null },
                items: [null, 1],
                missing: [{ y: 1 }],
                tuple: [null],
                map: { a: null, b: 1 },
            },
            { nullable: { a: null }, items: ['a'], missing: [{ x: 1 }], tuple: [false, 1] },
            { map: { a: true }, literal: { size: 'other' } },
            { literal: { size: 1 } },
            { literal: { size: true } },
        ],
        rejected: [
            { value: { nullable: { a: 1 } } },
            { value: { nullable: {} } },
            { value: { items: [null, 'a'] } },
            { value: { missing: [{ x: 1 }, { y: 1 }] } },
            { value: { tuple: [null, 1] } },
            { value: { map: { a: true, b: null } } },
            { value: { literal: { size: 2 } } },
        ],
    },
    // OpenAPI's formats of numbers (https://spec.openapis.org/oas/v3.1.0#data-types)
    numberFormats: {
        schema: {
            type: 'object',
            properties: {
                int32: { type: 'integer', format: 'int32' },
                int64: { type: 'integer', format: 'int64' },
                float: { type: 'number', format: 'float' },
                double: { type: ['number', 'null'], format: 'double' },
            },
        },
        samples: [{}, { int32: 1, int64: 2, float: 0.5, double: 1e300 }, { double: null }],
        rejected: [{ value: { int64: '2' } }, { value: { double: '1' } }],
    },
    // A key is declared by any schema of the same value, which gives its type
    requiredOfReference: {
        schema: {
            allOf: [{ $ref: '#/$defs/Base' }, { required: ['id'] }],
            $defs: {
                Base: {
                    type: 'object',
                    properties: { id: { type: 'string' }, note: { type: 'string' } },
                },
            },
        },
        samples: [{ id: 'a' }, { id: 'a', note: 'b' }],
        rejected: [{ value: { id: 1 } }],
    },
    requiredOfAdditionalProperties: {
        schema: {
            type: 'object',
            additionalProperties: { type: 'string' },
            required: ['a'],
        },
        samples: [{ a: 'a' }, { a: 'a', b: 'b' }],
        rejected: [{ value: { a: 1 } }, { value: { a: 'a', b: 1 } }],
    },
    requiredOfPattern: {
        schema: {
            type: 'object',
            patternProperties: { '^x-': { type: 'string' } },
            additionalProperties: { type: 'number' },
            required: ['x-a', 'b'],
        },
        samples: [
            { 'x-a': 'a', b: 1 },
            { 'x-a': 'a', 'x-b': 'b', b: 1, c: 2 },
        ],
        rejected: [{ value: { 'x-a': 1, b: 1 } }, { value: { 'x-a': 'a', b: 'b' } }],
    },
    // TypeScript can only give this pattern an index signature of every key, which must leave `name` its own type
    otherKeysBesidePattern: {
        schema: {
            type: 'object',
            properties: { name: { type: 'string' } },
            patternProperties: { '^[a-z]+_id$': { type: 'integer' } },
            additionalProperties: false,
        },
        samples: [{ name: 'a' }, { name: 'a', user_id: 1 }],
        rejected: [{ value: { name: 1 } }, { value: { user_id: true } }],
    },
    patternOfEveryKey: {
        schema: {
            type: 'object',
            properties: { a: { type: 'string' } },
            patternProperties: { '.*': { type: ['string', 'number'] } },
        },
        samples: [{}, { a: 'a' }, { a: 'a', b: 1, c: 'c' }],
        rejected: [{ value: { a: 1 } }, { value: { b: true } }],
    },
    nullableNarrowed: {
        schema: {
            allOf: [{ $ref: '#/$defs/MaybeName' }, { minLength: 1 }],
            $defs: { MaybeName: { type: ['string', 'null'] } },
        },
        samples: ['a', null],
        rejected: [{ value: 1 }, { value: {} }],
    },
    // Each level could be either branch until its own `y`. Only a few levels, as a validator that tries each branch in turn
    // takes twice as long for every one
    branchesOfRecursion: {
        schema: {
            $ref: '#/$defs/Tree',
            $defs: {
                Tree: {
                    anyOf: [
                        {
                            type: 'object',
                            properties: { x: { $ref: '#/$defs/Tree' }, y: { type: 'string' } },
                            required: ['y'],
                        },
                        {
                            type: 'object',
                            properties: { x: { $ref: '#/$defs/Tree' }, y: { type: 'number' } },
                            required: ['y'],
                        },
                    ],
                },
            },
        },
        samples: [
            { y: 1 },
            // eslint-disable-next-line unicorn/no-array-reduce -- Nests a value in each other
            Array.from({ length: 8 }).reduce<object>(
                (x, _, index) => ({ x, y: index % 3 ? index : 'a' }),
                { y: 1 }
            ),
        ],
        rejected: [{ value: { y: 1, x: { y: null } } }],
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
