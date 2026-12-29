import type { Context } from 'mocha';
import type { Schema, SchemaType } from 'juniper';
import type { SchemaNode } from '#internal/lib/flatten.js';
import { Ajv2020 } from 'ajv/dist/2020.js';
import ajvFormats from 'ajv-formats';
import { expectTypeOf } from 'expect-type';
import * as fc from 'fast-check';
import { expect } from '@leyman/expect';
import { defaultImport } from 'default-import';
import {
    ArraySchema,
    arraySchema,
    booleanSchema,
    customSchema,
    defineRecursive,
    enumSchema,
    mergeSchema,
    neverSchema,
    nullSchema,
    numberSchema,
    objectSchema,
    stringSchema,
    tupleSchema,
} from 'juniper';
import {
    JuniperArbitraryError,
    makeArbitrary,
    UnsatisfiableSchemaError,
    UnsupportedSchemaError,
} from 'juniper-arbitrary';
import { suite, test } from 'mocha-chain';
import { Builder } from '#internal/lib/build.js';
import { filtered, LazyArbitrary, uniqueArray } from '#internal/lib/filtered-arbitrary.js';
import { canonicalJson, isJsonEqual } from '#internal/lib/json.js';
import { SchemaIndex } from '#internal/lib/refs.js';
import { scalarValue, stringUnit } from '#internal/lib/strings.js';

// Rejects when drawing fails, on every fast-check the peer range allows: 5's `sample` rejects, while 4's throws
const draw = async <T>(
    arbitrary: fc.Arbitrary<T>,
    settings: { readonly numRuns: number; readonly seed: number }
): Promise<T[]> => fc.sample(arbitrary, settings);

const sample = async <T>(schema: Schema<T>): Promise<T[]> =>
    draw(makeArbitrary(schema), { numRuns: 200, seed: 42 });

const addFormats = defaultImport(ajvFormats);

// Not strict, since these test what a schema means rather than how it is written. Skipping the
// meta-schema check, which `makeArbitrary` makes, saves compiling the meta-schemas on every call.
// Only own properties, as JSON has no inherited ones.
const compile = (schema: Schema<unknown>): ((value: unknown) => boolean) => {
    const validate = addFormats(
        new Ajv2020({
            discriminator: true,
            logger: false,
            ownProperties: true,
            strict: false,
            validateSchema: false,
        })
    ).compile(schema.toJSON());
    return value => validate(value);
};

const expectAllValid = async (schema: Schema<unknown>): Promise<void> => {
    const validate = compile(schema);
    const values = await sample(schema);
    for (const value of values) {
        expect(validate(value), JSON.stringify(value)).to.equal(true);
    }
};

interface Tree {
    children: Tree[];
    value: number;
}

const tree = defineRecursive<Tree>('Tree', self =>
    objectSchema({
        properties: { value: numberSchema(), children: arraySchema(self) },
        required: ['value', 'children'],
    })
);

const definedName = stringSchema().minLength(1).define('Name');

// Formats lengthened to reach a `minLength`
const lengthenedFormats = [
    'byte',
    'email',
    'hostname',
    'idn-email',
    'idn-hostname',
    'iri',
    'iri-reference',
    'json-pointer',
    'relative-json-pointer',
    'uri',
    'uri-reference',
    'uri-template',
];

// `$ref`s that only resolve through an `$id` or an anchor
const idRefs: Readonly<Record<string, Schema<unknown>>> = {
    'embedded $id': customSchema({
        $ref: 'number.json',
        $defs: { number: { $id: 'number.json', type: 'number' } },
    }),
    'embedded absolute $id': customSchema({
        $ref: 'https://example.com/number.json',
        $defs: { number: { $id: 'https://example.com/number.json', type: 'number', minimum: 5 } },
    }),
    'relative $id inside another': customSchema({
        type: 'array',
        prefixItems: [
            { $ref: 'https://example.com/a/outer.json' },
            { $ref: 'https://example.com/a/inner.json' },
        ],
        items: false,
        minItems: 2,
        $defs: {
            outer: {
                $id: 'https://example.com/a/outer.json',
                $ref: 'inner.json',
                $defs: { inner: { $id: 'inner.json', type: 'string', minLength: 3 } },
            },
        },
    }),
    'pointer into an $id': customSchema({
        $ref: 'item.json#/$defs/positive',
        $defs: {
            item: { $id: 'item.json', $defs: { positive: { type: 'integer', minimum: 1 } } },
        },
    }),
    'pointer within an $id resolves in it': customSchema({
        $ref: 'resource.json',
        $defs: {
            x: { type: 'string' },
            resource: {
                $id: 'resource.json',
                // `allOf` wraps the `$ref`, since Ajv overflows its stack on a `$ref` beside `$id` that points back
                // into the resource: https://github.com/ajv-validator/ajv/issues/2699
                // @drop-when released https://github.com/ajv-validator/ajv/pull/2700
                allOf: [{ $ref: '#/$defs/x' }],
                $defs: { x: { type: 'number' } },
            },
        },
    }),
    $anchor: customSchema({
        type: 'array',
        prefixItems: [{ $ref: '#number' }, { $ref: 'resource.json#text' }],
        items: false,
        minItems: 2,
        $defs: {
            number: { $anchor: 'number', type: 'number' },
            resource: {
                $id: 'resource.json',
                $defs: { text: { $anchor: 'text', type: 'string', minLength: 1 } },
            },
        },
    }),
    'root with its own $id': customSchema({
        $id: 'https://example.com/schemas/root.json',
        $ref: 'number.json',
        $defs: {
            number: { $id: 'https://example.com/schemas/number.json', type: 'number', maximum: 0 },
        },
    }),
    'recursion through an $id': customSchema({
        $ref: 'list.json',
        $defs: {
            list: {
                $id: 'list.json',
                type: 'object',
                properties: { next: { anyOf: [{ type: 'null' }, { $ref: 'list.json' }] } },
                required: ['next'],
            },
        },
    }),
};

// The same `{ $ref: '#/$defs/v' }` in two resources, where it means a string in one and a number in the other
const refInTwoResources = customSchema({
    type: 'array',
    prefixItems: [{ $ref: 'a.json' }, { $ref: 'b.json' }],
    items: false,
    minItems: 2,
    $defs: {
        a: {
            $id: 'a.json',
            type: 'object',
            properties: { p: { $ref: '#/$defs/v' } },
            required: ['p'],
            $defs: { v: { type: 'string' } },
        },
        b: {
            $id: 'b.json',
            type: 'object',
            properties: { p: { $ref: '#/$defs/v' } },
            required: ['p'],
            $defs: { v: { type: 'number' } },
        },
    },
});

suite('makeArbitrary', () => {
    suite('Only generates valid values', () => {
        const cases: Readonly<Record<string, Schema<unknown>>> = {
            string: stringSchema(),
            'string lengths': stringSchema().minLength(2).maxLength(4),
            pattern: stringSchema().pattern('^[a-z]+$'),
            'several patterns': stringSchema().startsWith('foo').contains('mid').endsWith('bar'),
            'pattern and length': stringSchema().pattern('^a+$').maxLength(3),
            lookahead: stringSchema().pattern(String.raw`^(?=.*\d)(?=.*[a-z]).{8,}$`),
            'nested lookahead': stringSchema().pattern(String.raw`^(?=(a|\)))..$`),
            'content encoding': stringSchema().contentEncoding('base64'),
            'format with length': stringSchema().format('email').maxLength(12),
            'format with a long minLength': stringSchema().format('email').minLength(200),
            'format with both lengths': stringSchema().format('uri').minLength(30).maxLength(40),
            'pattern with a long minLength': stringSchema().pattern('^[a-z]+$').minLength(60),
            'format with pattern': stringSchema().format('uuid').pattern('^[0-9a-f-]+$'),
            'startsWith and a pattern anchored the same way': stringSchema()
                .startsWith('C-')
                .pattern('^C-[A-Z]{3}[0-9]{2}$'),
            'endsWith and a pattern anchored at both ends': stringSchema()
                .endsWith('99')
                .pattern('^C-[A-Z]{3}[0-9]{2}$'),
            'contains and a pattern anchored at both ends': stringSchema()
                .contains('X')
                .pattern('^C-[A-Z]{3}[0-9]{2}$'),
            'two endsWith': stringSchema().endsWith('ab').endsWith('b'),
            'affixes of escaped characters': stringSchema()
                .startsWith('a.b-(c')
                .endsWith('$x')
                .pattern(String.raw`^[a-z.(\-$]+$`),
            'format with startsWith': stringSchema().format('ipv4').startsWith('10.'),
            'format with endsWith': stringSchema().format('hostname').endsWith('.com'),
            'format with endsWith and maxLength': stringSchema()
                .format('email')
                .endsWith('@company.example')
                .maxLength(30),
            'format with a pattern its values satisfy': stringSchema()
                .format('date')
                .pattern('^[0-9-]+$'),
            'format checked by a function with a pattern': stringSchema()
                .format('date-time')
                .pattern('Z$'),
            'format the validator does not know with a pattern': stringSchema()
                .format('idn-hostname')
                .endsWith('.com'),
            'unknown format': stringSchema().format('made-up'),
            number: numberSchema(),
            'number bounds': numberSchema().minimum(1).maximum(2),
            'exclusive bounds': numberSchema().exclusiveMinimum(0).exclusiveMaximum(1),
            'fractional range without an integer': numberSchema().minimum(0.25).maximum(0.75),
            integer: numberSchema().type('integer'),
            'integer bounds': numberSchema().type('integer').minimum(-3.5).maximum(3.5),
            'exclusive integer bounds': numberSchema()
                .type('integer')
                .exclusiveMinimum(0)
                .exclusiveMaximum(3),
            'large integers': numberSchema()
                .type('integer')
                .minimum(2 ** 40),
            'integers past the safe ones': numberSchema()
                .type('integer')
                .minimum(2 ** 60),
            'negative integers past the safe ones': numberSchema()
                .type('integer')
                .exclusiveMaximum(-(2 ** 60)),
            'multiples past the safe integers': numberSchema().multipleOf(1e20).minimum(1e20),
            'odd multiples past the safe integers': numberSchema()
                .multipleOf(3)
                .minimum(2 ** 60),
            'tiny upper bound next to the step': numberSchema().multipleOf(1e20).maximum(-5e-324),
            'tiny lower bound next to the step': numberSchema().multipleOf(1e20).minimum(5e-324),
            'multipliers past the safe integers': numberSchema()
                .multipleOf(0.5)
                .minimum(2 ** 60),
            'multiple of': numberSchema().multipleOf(7).minimum(-100).maximum(100),
            'fractional multiple of': numberSchema().multipleOf(0.1).minimum(0).maximum(5),
            'several multiples': numberSchema().multipleOf(0.5).multipleOf(0.25),
            array: arraySchema(numberSchema()),
            'untyped items': arraySchema(),
            'array lengths': arraySchema(stringSchema()).minItems(2).maxItems(3),
            'unique items': arraySchema(numberSchema().type('integer').minimum(0).maximum(9))
                .uniqueItems(true)
                .minItems(2),
            // `{}` has a `constructor` only through its prototype, so it isn't an object this matches
            'not a property every object inherits': customSchema({
                not: { type: 'object', properties: { constructor: { enum: [false] } } },
            }),
            // Deep in a collection, a union once only took its first type (`null`), so this never filled
            'unique items of a union, in a collection': customSchema({
                type: 'array',
                items: {
                    type: 'array',
                    uniqueItems: true,
                    minItems: 2,
                    items: { type: ['null', 'number'] },
                },
            }),
            contains: arraySchema(numberSchema()).contains(numberSchema().minimum(1000)),
            'contains with limit': arraySchema(numberSchema().type('integer').minimum(0).maximum(3))
                .contains(numberSchema().minimum(3))
                .maxContains(2),
            'contains unique': arraySchema(numberSchema())
                .contains(numberSchema().minimum(3))
                .uniqueItems(true),
            'prefix items and rest': arraySchema(stringSchema()).prefixItem(numberSchema()),
            'prefix with maxItems': arraySchema(stringSchema())
                .prefixItem(numberSchema())
                .prefixItem(numberSchema())
                .maxItems(1),
            tuple: tupleSchema().prefixItem(numberSchema()).prefixItem(stringSchema()),
            object: objectSchema({
                properties: { a: numberSchema(), b: stringSchema() },
                required: ['b'],
            }),
            'closed object': objectSchema()
                .properties({ a: numberSchema() })
                .additionalProperties(false),
            'typed additional properties': objectSchema()
                .additionalProperties(numberSchema())
                .minProperties(2),
            'maxProperties leaves room': objectSchema()
                .properties({ a: numberSchema() })
                .maxProperties(9),
            'maxProperties smaller than properties': objectSchema()
                .properties({ a: numberSchema(), b: numberSchema(), c: numberSchema() })
                .maxProperties(1),
            'maxProperties with pattern and additional properties': objectSchema()
                .properties({ a: numberSchema() })
                .patternProperties('^x', numberSchema())
                .maxProperties(2),
            'minProperties beyond declared': objectSchema()
                .properties({ a: numberSchema() })
                .minProperties(3),
            'minProperties only patterns can reach': customSchema({
                type: 'object',
                properties: { a: { type: 'number' } },
                patternProperties: { '^x': { type: 'number' } },
                additionalProperties: false,
                minProperties: 2,
            }),
            'required keys at maxProperties': objectSchema({
                properties: { a: numberSchema(), b: numberSchema() },
                required: ['a'],
            }).maxProperties(1),
            'dependent required beyond maxProperties': objectSchema()
                .properties({ a: numberSchema(), b: numberSchema(), c: numberSchema() })
                .dependentRequired('a', ['b', 'c'])
                .maxProperties(2),
            'minProperties beyond required': objectSchema()
                .properties({ a: numberSchema(), b: numberSchema() })
                .additionalProperties(false)
                .minProperties(1),
            'pattern properties': objectSchema()
                .patternProperties('^x', numberSchema())
                .additionalProperties(false),
            'pattern covers a required key': customSchema({
                type: 'object',
                required: ['xa'],
                patternProperties: { '^x': { type: 'number' } },
                additionalProperties: false,
            }),
            'pattern forbidding keys': customSchema({
                type: 'object',
                patternProperties: { '^x': false },
            }),
            'required without a declaration': customSchema({
                type: 'object',
                required: ['a'],
                additionalProperties: { type: 'number' },
            }),
            'property names': customSchema({
                type: 'object',
                propertyNames: { pattern: '^k' },
                additionalProperties: { type: 'number' },
            }),
            'dependent required': objectSchema()
                .properties({ a: numberSchema(), b: numberSchema() })
                .dependentRequired('a', ['b']),
            'dependent schemas': customSchema({
                type: 'object',
                properties: { a: { type: 'number' } },
                dependentSchemas: { a: { required: ['b'], properties: { b: { const: 1 } } } },
            }),
            enum: enumSchema({ enum: ['a', 'b', 1, null] }),
            const: enumSchema({ enum: ['x'] }),
            'enum beside other keywords': customSchema({
                enum: [1, 2, 'a'],
                type: 'number',
                minimum: 2,
            }),
            'enum merged': mergeSchema()
                .allOf(enumSchema({ enum: [1, 2, 3] }))
                .allOf(enumSchema({ enum: [2, 3, 4] })),
            'objects in enum': customSchema({ const: { a: [1, null] } }),
            'arrays in enum': customSchema({ const: [1, 'a'] }),
            'enum filtered to integers': customSchema({ enum: [1, 1.5], type: 'integer' }),
            'property names forbidden': customSchema({
                type: 'object',
                propertyNames: false,
            }),
            ...idRefs,
            'two contains that compete for a tuple item': tupleSchema()
                .prefixItem(mergeSchema().anyOf([stringSchema(), numberSchema()]))
                .prefixItem(stringSchema())
                .allOf(arraySchema().contains(stringSchema()))
                .allOf(arraySchema().contains(numberSchema())),
            'both set minContains': customSchema({
                type: 'array',
                allOf: [
                    { contains: { type: 'number' }, minContains: 1 },
                    { contains: { minimum: 1 }, minContains: 2 },
                ],
            }),
            'unique objects and arrays': arraySchema(
                mergeSchema().anyOf([
                    arraySchema(numberSchema()),
                    objectSchema({
                        properties: { b: numberSchema(), a: numberSchema() },
                        required: ['b', 'a'],
                    }),
                ])
            ).uniqueItems(true),
            'equal bounds': numberSchema().minimum(1).maximum(1),
            'allOf closed object then pattern': mergeSchema()
                .allOf(objectSchema().additionalProperties(numberSchema()))
                .allOf(objectSchema().patternProperties('^x', numberSchema())),
            null: nullSchema(),
            boolean: booleanSchema(),
            nullable: stringSchema().nullable(),
            'anything goes': mergeSchema(),
            'keywords with no type': customSchema({ minLength: 3, minimum: 3, minItems: 1 }),
            anyOf: mergeSchema().anyOf([numberSchema(), stringSchema()]),
            oneOf: mergeSchema().oneOf([numberSchema().minimum(0), numberSchema().maximum(5)]),
            'allOf numbers': mergeSchema()
                .allOf(numberSchema().minimum(5))
                .allOf(numberSchema().type('integer').maximum(6)),
            'allOf integer then number': mergeSchema()
                .allOf(numberSchema().type('integer'))
                .allOf(numberSchema()),
            'allOf objects': mergeSchema()
                .allOf(objectSchema({ properties: { a: numberSchema() }, required: ['a'] }))
                .allOf(objectSchema({ properties: { b: numberSchema() }, required: ['b'] })),
            'allOf the same property': mergeSchema()
                .allOf(objectSchema().properties({ a: numberSchema().minimum(1) }))
                .allOf(objectSchema().properties({ a: numberSchema().maximum(2) })),
            'allOf closed object': mergeSchema()
                .allOf(objectSchema().additionalProperties(false))
                .allOf(objectSchema().properties({ a: numberSchema() })),
            'allOf object then closed': mergeSchema()
                .allOf(objectSchema().properties({ a: numberSchema() }))
                .allOf(objectSchema().additionalProperties(false)),
            'allOf closed branch covering by pattern': customSchema({
                type: 'object',
                allOf: [
                    { additionalProperties: false, patternProperties: { '^a': true } },
                    { properties: { ab: { type: 'number' }, b: { type: 'number' } } },
                ],
            }),
            'closed branch with unevaluated properties': customSchema({
                type: 'object',
                allOf: [{ additionalProperties: { type: 'number' } }],
                properties: { a: { type: 'string' }, b: { type: 'number' } },
                unevaluatedProperties: false,
            }),
            'allOf items and prefix': customSchema({
                allOf: [
                    { items: { type: 'number' } },
                    { prefixItems: [{ type: 'number' }, { minimum: 1 }] },
                    { prefixItems: [{ minimum: 0 }] },
                ],
            }),
            'allOf prefix then items': customSchema({
                allOf: [{ prefixItems: [{ type: 'number' }] }, { items: { type: 'number' } }],
                type: 'array',
            }),
            not: numberSchema().not(numberSchema().minimum(0)),
            if: objectSchema({
                properties: { k: stringSchema(), v: numberSchema() },
            }).if(
                objectSchema({
                    properties: { k: enumSchema({ enum: ['x'] }) },
                    required: ['k'],
                }),
                {
                    // eslint-disable-next-line unicorn/no-thenable -- Juniper's `if` keyword
                    then: objectSchema({ properties: { v: numberSchema() }, required: ['v'] }),
                }
            ),
            'if without then or else': customSchema({ if: { type: 'number' } }),
            'unevaluated properties': customSchema({
                allOf: [{ properties: { a: { type: 'number' } } }],
                unevaluatedProperties: false,
            }),
            'never in optional property': objectSchema().properties({ a: neverSchema() }),
            'never in items': customSchema({ type: 'array', items: false }),
            'never in prefix items': customSchema({
                type: 'array',
                prefixItems: [{ type: 'number' }, false, { type: 'number' }],
            }),
            'never in anyOf': mergeSchema().anyOf([neverSchema(), numberSchema()]),
            'closed additional keys by pattern': customSchema({
                type: 'object',
                additionalProperties: false,
                patternProperties: { '^x': { type: 'number' } },
            }),
            'definition used twice': objectSchema({
                properties: { a: definedName, b: definedName },
                required: ['a'],
            }),
            'ref with escaped path': customSchema({
                $ref: '#/$defs/a~1b%20c',
                $defs: { 'a/b c': { type: 'number' } },
            }),
            'ref to a property': customSchema({
                type: 'object',
                properties: {
                    a: { type: 'string', not: { const: 'x' } },
                    b: { $ref: '#/properties/a' },
                },
            }),
            'nullable recursion': defineRecursive<{ next: unknown }>('List', self =>
                objectSchema({ properties: { next: self.nullable() }, required: ['next'] })
            ),
            'optional recursion': defineRecursive<object>('Binary', self =>
                objectSchema().properties({ left: self, right: self })
            ),
            'recursive union': defineRecursive<unknown>('Expression', self =>
                mergeSchema().anyOf([
                    numberSchema(),
                    objectSchema({
                        properties: { args: arraySchema(self).minItems(1) },
                        required: ['args'],
                    }),
                ])
            ),
            'recursive additional properties': defineRecursive<object>('Nested', self =>
                objectSchema().additionalProperties(self)
            ),
            'recursive optional properties within maxProperties': defineRecursive<object>(
                'Bounded',
                self => objectSchema().properties({ left: self, right: self }).maxProperties(1)
            ),
            'recursive optional properties beyond minProperties': defineRecursive<object>(
                'Leaf',
                self =>
                    objectSchema()
                        .properties({ leaf: numberSchema(), next: self })
                        .additionalProperties(false)
                        .minProperties(1)
            ),
            'recursive pattern properties': defineRecursive<object>('Patterned', self =>
                objectSchema().patternProperties('^p', self)
            ),
            'recursive contains': defineRecursive<unknown[]>('Holder', self =>
                arraySchema(self).contains(self).minContains(0)
            ),
            'recursive prefix items': customSchema({
                type: 'array',
                prefixItems: [{ $ref: '#' }, { type: 'number' }],
                items: false,
            }),
            tree,
            // Schemas that only have values at the edge of what they allow, so building throws if
            // the edge is missed
            'one integer past the safe ones': numberSchema()
                .type('integer')
                .minimum(2 ** 60)
                .maximum(2 ** 60),
            'contains in an array of one item': customSchema({
                type: 'array',
                contains: { const: 1 },
                maxItems: 1,
            }),
            'exactly as many properties as allowed': objectSchema()
                .minProperties(2)
                .maxProperties(2),
            'number made integer by allOf': customSchema({
                type: 'number',
                allOf: [{ type: 'integer' }],
            }),
            'enum beside allOf': customSchema({ enum: [1, 2, 'a'], allOf: [{ type: 'number' }] }),
            'as many unique items as an enum has values': arraySchema(
                enumSchema({ enum: ['a', 'b'] })
            )
                .uniqueItems(true)
                .minItems(2),
            'more items than a type has values, without uniqueItems': arraySchema(booleanSchema())
                .minItems(3)
                .maxItems(3),
            'unique items that cannot exist': customSchema({
                type: 'array',
                items: false,
                uniqueItems: true,
            }),
            'a required property beside a pattern it does not match': customSchema({
                type: 'object',
                properties: { a: { type: 'string' } },
                required: ['a'],
                patternProperties: { '^x': { type: 'number' } },
            }),
            'an unknown keyword holding null': customSchema({ type: 'number', 'x-note': null }),
            // Generated from at random, none of these would turn up a value: each is aimed at
            'narrow oneOf branches': customSchema({
                oneOf: [
                    { type: 'string', pattern: '^a{5}$' },
                    { type: 'integer', minimum: 1000, maximum: 1001 },
                ],
            }),
            'narrow if, then and else': customSchema({
                if: { type: 'string' },
                // eslint-disable-next-line unicorn/no-thenable -- JSON Schema's `if` keyword
                then: { pattern: '^a{5}$' },
                else: { type: 'integer', minimum: 1000, maximum: 1001 },
            }),
            'narrow dependent schemas': customSchema({
                type: 'object',
                properties: { a: { const: 'x' } },
                required: ['a'],
                dependentSchemas: { a: { required: ['b'], properties: { b: { const: 'y' } } } },
            }),
            'a large array of items only the validator checks': customSchema({
                type: 'array',
                items: { $ref: '#/$defs/odd' },
                minItems: 30,
                $defs: {
                    odd: { type: 'integer', minimum: 0, maximum: 1000, not: { multipleOf: 2 } },
                },
            }),
            // Each dependency doubles the ways to satisfy the schema: a million, unless cut short
            'many conditionals': customSchema({
                type: 'object',
                dependentRequired: Object.fromEntries(
                    Array.from({ length: 20 }, (_, index) => [`k${index}`, [`v${index}`]])
                ),
            }),
            'the same reference in two resources': refInTwoResources,
            'several multipleOf, one a multiple of the others': customSchema({
                type: 'number',
                allOf: [{ multipleOf: 1 }, { multipleOf: 1000 }],
                minimum: 0,
                maximum: 1e6,
            }),
            'a required key a Unicode pattern of another allOf branch covers': customSchema({
                type: 'object',
                required: ['É'],
                allOf: [
                    {
                        additionalProperties: { type: 'string' },
                        patternProperties: { [String.raw`^\p{Lu}$`]: {} },
                    },
                    { properties: { É: { type: 'number' } } },
                ],
            }),
            'a reference inside an $id, beside a check only the validator makes': customSchema({
                type: 'object',
                properties: {
                    a: {
                        $id: 'a.json',
                        type: 'object',
                        properties: { p: { $ref: '#/$defs/v', not: { const: 0 } } },
                        required: ['p'],
                        $defs: { v: { type: 'number' } },
                    },
                },
                required: ['a'],
                $defs: { v: { type: 'string' } },
            }),
        };

        for (const [name, schema] of Object.entries(cases)) {
            test(name, async () => {
                await expectAllValid(schema);
            });
        }

        const formats = [
            'binary',
            'byte',
            'date',
            'date-time',
            'duration',
            'email',
            'hostname',
            'idn-email',
            'idn-hostname',
            'ipv4',
            'ipv6',
            'iri',
            'iri-reference',
            'json-pointer',
            'password',
            'regex',
            'relative-json-pointer',
            'time',
            'uri',
            'uri-reference',
            'uri-template',
            'uuid',
        ];
        for (const format of formats) {
            test(`format ${format}`, async () => {
                await expectAllValid(stringSchema().format(format));
            });
        }

        // A `maxLength` of `Infinity` sets no limit
        const lengthWindows: Readonly<Record<string, readonly [number, number]>> = {
            '30-40': [30, 40],
            'exactly 24': [24, 24],
            'at least 200': [200, Number.POSITIVE_INFINITY],
        };
        for (const format of lengthenedFormats) {
            for (const [name, [minLength, maxLength]] of Object.entries(lengthWindows)) {
                test(`format ${format} of ${name}`, async () => {
                    await expectAllValid(
                        stringSchema().format(format).minLength(minLength).maxLength(maxLength)
                    );
                });
            }
        }
        test('format hostname one character longer than drawn', async () => {
            await expectAllValid(stringSchema().format('hostname').minLength(6).maxLength(6));
        });
        test('format hostname near its longest', async () => {
            await expectAllValid(stringSchema().format('hostname').minLength(250));
        });
        test('format email past its longest local part', async () => {
            await expectAllValid(stringSchema().format('email').minLength(300));
        });

        // A hyphen 3rd and 4th marks an A-label (`xn--`), which RFC 5891 §4.2.3.1 keeps out of
        // IDN hostnames unless it is one. juniper-validator's tests check these values in full.
        const domainsOf: readonly (readonly [string, (value: string) => string])[] = [
            ['idn-hostname', value => value],
            ['idn-email', value => value.slice(value.lastIndexOf('@') + 1)],
        ];
        for (const [format, domainOf] of domainsOf) {
            test(`format ${format} without hyphens 3rd and 4th in a label`, async function (this: Context) {
                // Thousands of values, as about 1 in 1000 drawn has them
                this.timeout(10_000);
                const schema = stringSchema().format(format);
                // A seed whose values have some, both hostnames and email addresses
                const values = await fc.sample(makeArbitrary(schema), { numRuns: 5000, seed: 42 });
                for (const value of values) {
                    const labels = domainOf(value).split('.');
                    expect(
                        labels.filter(label => label.slice(2, 4) === '--'),
                        value
                    ).to.deep.equal([]);
                }
            });
            test(`format ${format} lengthened without hyphens 3rd and 4th in a label`, async function (this: Context) {
                this.timeout(10_000);
                const schema = stringSchema().format(format).minLength(6).maxLength(100);
                const values = await fc.sample(makeArbitrary(schema), { numRuns: 1000, seed: 7 });
                for (const value of values) {
                    const labels = domainOf(value).split('.');
                    expect(
                        labels.filter(label => label.slice(2, 4) === '--'),
                        value
                    ).to.deep.equal([]);
                }
            });
        }

        test('numbers at any magnitude', async () => {
            await fc.assert(
                // eslint-disable-next-line @typescript-eslint/no-deprecated -- the only name that awaits its predicate on fast-check 4
                fc.asyncProperty(
                    fc.double({ min: -1e30, max: 1e30, noNaN: true }),
                    fc.constantFrom(null, 1, 3, 0.5, 1e20),
                    fc.boolean(),
                    // Else the values differ on every run, and a failure can't be replayed
                    fc.integer(),
                    async (minimum, multipleOf, isInteger, seed) => {
                        let schema = numberSchema().minimum(minimum);
                        if (multipleOf !== null) {
                            schema = schema.multipleOf(multipleOf);
                        }
                        if (isInteger) {
                            schema = schema.type('integer');
                        }
                        // Ajv reads a quotient of 1e21 or more as not an integer
                        if (multipleOf !== null && minimum / multipleOf >= 1e21) {
                            expect(() => makeArbitrary(schema)).to.throw(UnsatisfiableSchemaError);
                            return;
                        }
                        const validate = compile(schema);
                        const values = await fc.sample(makeArbitrary(schema), {
                            numRuns: 20,
                            seed,
                        });
                        for (const value of values) {
                            expect(validate(value), JSON.stringify(value)).to.equal(true);
                        }
                    }
                ),
                { numRuns: 100, seed: 42 }
            );
        });
    });

    suite('Aims true without the validator', () => {
        // With its checks switched off, these only come out valid if the generators got them right
        const cases: Readonly<Record<string, Schema<unknown>>> = {
            'string lengths': stringSchema().minLength(2).maxLength(4),
            pattern: stringSchema().pattern('^[a-z]+$'),
            format: stringSchema().format('date-time'),
            'number bounds': numberSchema().exclusiveMinimum(0).maximum(2),
            integer: numberSchema().type('integer').minimum(-3.5).maximum(3.5),
            'multiple of': numberSchema().multipleOf(7).minimum(-100).maximum(100),
            'integers past the safe ones': numberSchema()
                .type('integer')
                .exclusiveMinimum(2 ** 60),
            'multiples of one past the safe integers': numberSchema()
                .multipleOf(1)
                .minimum(2 ** 60),
            'array lengths': arraySchema(stringSchema()).minItems(2).maxItems(3),
            'unique items': arraySchema(numberSchema().type('integer').minimum(0).maximum(9))
                .uniqueItems(true)
                .minItems(2),
            contains: arraySchema(numberSchema()).contains(numberSchema().minimum(1000)),
            'contains only a prefix item can match': arraySchema(numberSchema())
                .prefixItem(numberSchema())
                .prefixItem(stringSchema())
                .contains(stringSchema()),
            'contains in a closed tuple': tupleSchema()
                .prefixItem(mergeSchema().anyOf([stringSchema(), numberSchema()]))
                .contains(stringSchema()),
            'contains matched within the prefix and after': arraySchema(stringSchema())
                .prefixItem(mergeSchema().anyOf([stringSchema(), numberSchema()]))
                .contains(stringSchema())
                .minContains(3)
                .maxItems(3),
            'prefix item recursing beside contains': defineRecursive<unknown[]>('Held', self =>
                arraySchema(numberSchema())
                    .prefixItem(mergeSchema().anyOf([nullSchema(), self]))
                    .contains(numberSchema())
            ),
            'two contains no item can match both of': arraySchema()
                .contains(numberSchema())
                .allOf(arraySchema().contains(stringSchema()))
                .maxItems(2),
            'three contains with room for two items': customSchema({
                type: 'array',
                maxItems: 2,
                allOf: [
                    { contains: { type: 'number' } },
                    { contains: { type: 'string' } },
                    { contains: { minimum: 3 } },
                ],
            }),
            'minContains without its contains': customSchema({
                type: 'array',
                items: { type: 'number' },
                allOf: [{ contains: { minimum: 5 } }, { minContains: 3 }],
                maxItems: 1,
            }),
            tuple: tupleSchema().prefixItem(numberSchema()).prefixItem(stringSchema()),
            object: objectSchema({
                properties: { a: numberSchema(), b: stringSchema() },
                required: ['b'],
            }),
            'closed object': objectSchema()
                .properties({ a: numberSchema() })
                .additionalProperties(false),
            'typed additional properties': objectSchema()
                .additionalProperties(numberSchema())
                .minProperties(2),
            'dependent required': objectSchema()
                .properties({ a: numberSchema(), b: numberSchema() })
                .dependentRequired('a', ['b']),
            'pattern covers a required key': customSchema({
                type: 'object',
                required: ['xa'],
                patternProperties: { '^x': { type: 'number' } },
                additionalProperties: false,
            }),
            'patterns making up minProperties': customSchema({
                type: 'object',
                properties: { x1: { type: 'number' } },
                patternProperties: { '^x[0-9]$': { type: 'number' }, '^y$': { type: 'string' } },
                additionalProperties: false,
                minProperties: 9,
                maxProperties: 10,
            }),
            'patterns making up minProperties, in a recursive schema': defineRecursive<object>(
                'Keyed',
                self =>
                    objectSchema()
                        .patternProperties('^x', mergeSchema().anyOf([numberSchema(), self]))
                        .additionalProperties(false)
                        .minProperties(4)
            ),
            'patterns covering a declared key': customSchema({
                type: 'object',
                properties: { xa: { minimum: 0 } },
                required: ['xa'],
                patternProperties: {
                    '^x': { type: 'number' },
                    '^xa$': { maximum: 5 },
                },
                additionalProperties: false,
            }),
            'maxProperties smaller than properties': objectSchema()
                .properties({ a: numberSchema(), b: numberSchema(), c: numberSchema() })
                .maxProperties(1),
            'maxProperties with pattern and additional properties': objectSchema()
                .properties({ a: numberSchema() })
                .patternProperties('^x', numberSchema())
                .maxProperties(2),
            'minProperties beyond required': objectSchema()
                .properties({ a: numberSchema(), b: numberSchema() })
                .additionalProperties(false)
                .minProperties(1),
            'minProperties beyond declared': objectSchema()
                .properties({ a: numberSchema() })
                .minProperties(3),
            'dependent required beyond maxProperties': objectSchema()
                .properties({ a: numberSchema(), b: numberSchema(), c: numberSchema() })
                .dependentRequired('a', ['b', 'c'])
                .maxProperties(2),
            'dependent required in a closed object': objectSchema()
                .properties({ a: numberSchema(), b: numberSchema() })
                .additionalProperties(false)
                .dependentRequired('a', ['b']),
            'allOf closed object': mergeSchema()
                .allOf(objectSchema().additionalProperties(false))
                .allOf(objectSchema().properties({ a: numberSchema(), b: numberSchema() })),
            'allOf object then closed': mergeSchema()
                .allOf(objectSchema().properties({ a: numberSchema() }))
                .allOf(
                    objectSchema().properties({ b: numberSchema() }).additionalProperties(false)
                ),
            'allOf typed additional properties': customSchema({
                type: 'object',
                allOf: [
                    { properties: { a: { type: 'number' } } },
                    { additionalProperties: { minimum: 1 } },
                ],
            }),
            anyOf: mergeSchema().anyOf([numberSchema(), stringSchema()]),
            allOf: mergeSchema()
                .allOf(numberSchema().minimum(5))
                .allOf(numberSchema().type('integer').maximum(6)),
            tree,
            ...idRefs,
            'the same reference in two resources': refInTwoResources,
            'bounds both inclusive and exclusive': customSchema({
                type: 'integer',
                minimum: 0,
                exclusiveMinimum: 0,
                maximum: 2,
                exclusiveMaximum: 2,
            }),
            'multiple of with exclusive bounds on multiples': numberSchema()
                .multipleOf(7)
                .exclusiveMinimum(7)
                .exclusiveMaximum(70),
            'odd multiples past the safe integers': numberSchema()
                .multipleOf(3)
                .minimum(2 ** 60),
            'odd multiples past the safe integers, closely bounded': numberSchema()
                .multipleOf(3)
                .minimum(2 ** 60)
                .maximum(2 ** 60 + 2 ** 12),
            'odd multiples below the safe integers': numberSchema()
                .multipleOf(3)
                .maximum(-(2 ** 60)),
            'fractional multiples past the safe integers': numberSchema()
                .multipleOf(0.5)
                .minimum(2 ** 60),
            'multiples past the safe integers': numberSchema().multipleOf(1e20).minimum(1e20),
            'unbounded number': numberSchema(),
            'number with only an upper bound': numberSchema().maximum(0),
            'number with only a lower bound': numberSchema().minimum(0),
            'enum values of other types': customSchema({
                enum: [null, 1, 1.5, 'a', [], {}, true],
                type: ['null', 'integer', 'array'],
            }),
            'pattern with a Unicode property': stringSchema().pattern(String.raw`^\p{Lu}{3}$`),
            'prefix items and rest': arraySchema(stringSchema()).prefixItem(numberSchema()),
            'prefix with maxItems': arraySchema(stringSchema())
                .prefixItem(numberSchema())
                .prefixItem(numberSchema())
                .maxItems(1),
            'contains with maxItems': arraySchema(numberSchema())
                .contains(numberSchema().minimum(1000))
                .maxItems(2),
            'prefix and contains with maxItems': arraySchema(numberSchema())
                .prefixItem(stringSchema())
                .contains(numberSchema().minimum(1000))
                .maxItems(3),
            'required without a declaration': customSchema({
                type: 'object',
                required: ['a'],
                additionalProperties: { type: 'number' },
            }),
            'required keys at maxProperties': objectSchema({
                properties: { a: numberSchema(), b: numberSchema() },
                required: ['a'],
            }).maxProperties(1),
            'required keys below maxProperties': objectSchema({
                properties: { a: numberSchema(), b: numberSchema(), c: numberSchema() },
                required: ['a'],
            })
                .additionalProperties(false)
                .maxProperties(2),
            'recursive prefix items with items after': customSchema({
                type: 'array',
                prefixItems: [{ $ref: '#' }, { type: 'number' }],
                items: { type: 'string' },
            }),
            'pattern and typed additional properties': customSchema({
                type: 'object',
                patternProperties: { '^[a-m]': { type: 'number' } },
                additionalProperties: { type: 'string' },
            }),
            'a declared key a Unicode pattern covers': customSchema({
                type: 'object',
                properties: { É: {} },
                required: ['É'],
                patternProperties: { [String.raw`^\p{Lu}$`]: { type: 'number' } },
            }),
            'minProperties beyond required and optional': objectSchema({
                properties: { a: numberSchema(), b: numberSchema() },
                required: ['a'],
            })
                .additionalProperties(numberSchema())
                .minProperties(4),
            // Every keyword allOf merges, each value only valid if the merge kept the stricter one
            'allOf string lengths': customSchema({
                allOf: [{ type: 'string', maxLength: 6 }, { maxLength: 3 }],
            }),
            'allOf exclusive bounds': customSchema({
                allOf: [
                    { type: 'number', exclusiveMinimum: 0, exclusiveMaximum: 10 },
                    { exclusiveMinimum: 5, exclusiveMaximum: 6 },
                ],
            }),
            'allOf multipleOf': customSchema({ allOf: [{ type: 'integer' }, { multipleOf: 3 }] }),
            'allOf format': customSchema({ allOf: [{ type: 'string' }, { format: 'date' }] }),
            'allOf maxItems': customSchema({
                allOf: [
                    { type: 'array', items: { type: 'integer' }, maxItems: 5 },
                    { maxItems: 2 },
                ],
            }),
            'allOf contains': customSchema({
                allOf: [{ type: 'array', items: { type: 'integer' } }, { contains: { const: 1 } }],
            }),
            'allOf uniqueItems': customSchema({
                allOf: [
                    { type: 'array', items: { type: 'integer', minimum: 0, maximum: 3 } },
                    { uniqueItems: true },
                ],
            }),
            'allOf minProperties': customSchema({
                allOf: [
                    {
                        type: 'object',
                        properties: { a: {}, b: {} },
                        additionalProperties: false,
                        minProperties: 1,
                    },
                    { minProperties: 2 },
                ],
            }),
            'allOf propertyNames': customSchema({
                allOf: [
                    { type: 'object', additionalProperties: { type: 'number' } },
                    { propertyNames: { pattern: '^k' } },
                ],
            }),
        };
        for (const [name, schema] of Object.entries(cases)) {
            test(name, async () => {
                const root = schema.toJSON() as SchemaNode;
                const builder = new Builder({ root, validatorFor: () => () => true });
                const arbitrary = builder.build(root, '#');
                const validate = compile(schema);
                const values = await fc.sample(arbitrary, { numRuns: 200, seed: 42 });
                for (const value of values) {
                    expect(validate(value), JSON.stringify(value)).to.equal(true);
                    // Not `Infinity`, which JSON writes as `null`
                    // eslint-disable-next-line unicorn/prefer-structured-clone -- JSON is the point
                    expect(JSON.parse(JSON.stringify(value))).to.deep.equal(value);
                }
            });
        }

        // Each part checked costs a validator and retries, and each part left unchecked must be
        // generated exactly, or values a collection holds many of rarely all come out valid
        const checkedParts: Readonly<
            Record<string, readonly [Schema<unknown>, readonly string[]]>
        > = {
            'string lengths': [stringSchema().minLength(2).maxLength(4), []],
            pattern: [stringSchema().pattern('^[a-z]+$'), []],
            'pattern and length': [stringSchema().pattern('^[a-z]+$').maxLength(3), ['#']],
            'two patterns': [stringSchema().pattern('^a').pattern('b$'), ['#']],
            lookahead: [stringSchema().pattern('^(?=a).+$'), ['#']],
            format: [stringSchema().format('date'), []],
            'format and pattern': [stringSchema().format('date').pattern('^2'), ['#']],
            'format and length': [stringSchema().format('date').maxLength(10), ['#']],
            'two formats': [
                customSchema({ type: 'string', allOf: [{ format: 'date' }, { format: 'time' }] }),
                ['#'],
            ],
            'two formats with no generator': [
                customSchema({
                    type: 'string',
                    allOf: [{ format: 'password' }, { format: 'binary' }],
                }),
                ['#'],
            ],
            integers: [numberSchema().type('integer').minimum(0).maximum(5), []],
            'multiple of': [numberSchema().multipleOf(7), []],
            'fractional multiple of': [numberSchema().multipleOf(0.1), ['#']],
            'two multiples': [
                customSchema({ type: 'number', allOf: [{ multipleOf: 2 }, { multipleOf: 3 }] }),
                ['#'],
            ],
            'integers past the safe ones': [
                numberSchema()
                    .type('integer')
                    .minimum(2 ** 60),
                [],
            ],
            'odd multiples past the safe integers': [
                numberSchema()
                    .multipleOf(3)
                    .minimum(2 ** 60),
                ['#'],
            ],
            number: [numberSchema().minimum(0), []],
            enum: [enumSchema({ enum: [1, 2] }), ['#']],
            contains: [arraySchema(numberSchema()).contains(numberSchema().minimum(5)), []],
            'two contains': [
                customSchema({
                    type: 'array',
                    allOf: [{ contains: { type: 'number' } }, { contains: { minimum: 5 } }],
                }),
                ['#'],
            ],
            maxContains: [
                arraySchema(numberSchema()).contains(numberSchema().minimum(5)).maxContains(2),
                ['#'],
            ],
            'maxContains in allOf': [
                customSchema({
                    type: 'array',
                    allOf: [{ contains: { minimum: 5 } }, { maxContains: 2 }],
                }),
                ['#'],
            ],
            'unique items': [arraySchema(numberSchema()).uniqueItems(true), []],
            'unique items after a prefix': [
                arraySchema(numberSchema()).prefixItem(stringSchema()).uniqueItems(true),
                ['#'],
            ],
            'unique items with contains': [
                arraySchema(numberSchema()).contains(numberSchema().minimum(5)).uniqueItems(true),
                ['#'],
            ],
            object: [objectSchema({ properties: { a: numberSchema() }, required: ['a'] }), []],
            'pattern properties': [
                customSchema({ type: 'object', patternProperties: { '^x': { type: 'number' } } }),
                ['#'],
            ],
            'property names': [
                customSchema({ type: 'object', propertyNames: { pattern: '^k' } }),
                ['#/propertyNames'],
            ],
            'two property names': [
                customSchema({
                    type: 'object',
                    allOf: [
                        { propertyNames: { pattern: '^k' } },
                        { propertyNames: { maxLength: 3 } },
                    ],
                }),
                ['#/propertyNames', '#'],
            ],
            'more properties than declared in a closed object': [
                customSchema({
                    type: 'object',
                    properties: { a: {} },
                    additionalProperties: false,
                    minProperties: 2,
                }),
                ['#'],
            ],
            not: [customSchema({ type: 'number', not: { const: 0 } }), ['#']],
            oneOf: [customSchema({ oneOf: [{ type: 'number' }, { type: 'string' }] }), ['#']],
            if: [
                // eslint-disable-next-line unicorn/no-thenable -- JSON Schema's `if` keyword
                customSchema({ if: { type: 'number' }, then: { minimum: 0 } }),
                ['#'],
            ],
            unevaluatedItems: [customSchema({ type: 'array', unevaluatedItems: false }), ['#']],
            unevaluatedProperties: [
                customSchema({ type: 'object', unevaluatedProperties: false }),
                ['#'],
            ],
            $dynamicRef: [
                customSchema({
                    $dynamicAnchor: 'a',
                    type: 'array',
                    items: { $dynamicRef: '#a' },
                }),
                ['#/items'],
            ],
            'allOf items then prefix': [
                customSchema({
                    allOf: [{ items: { type: 'number' } }, { prefixItems: [{ type: 'number' }] }],
                }),
                ['#'],
            ],
            'allOf prefix then items': [
                customSchema({
                    allOf: [{ prefixItems: [{ type: 'number' }] }, { items: { type: 'number' } }],
                }),
                ['#'],
            ],
            'allOf additional then pattern properties': [
                customSchema({
                    type: 'object',
                    allOf: [
                        { additionalProperties: { type: 'number' } },
                        { patternProperties: { '^x': { type: 'number' } } },
                    ],
                }),
                ['#'],
            ],
            'allOf pattern then additional properties': [
                customSchema({
                    type: 'object',
                    allOf: [
                        { patternProperties: { '^x': { type: 'number' } } },
                        { additionalProperties: { type: 'number' } },
                    ],
                }),
                ['#'],
            ],
            'multiples past the safe integers': [
                numberSchema().multipleOf(1e20).minimum(1e20),
                ['#'],
            ],
            'pattern and minLength': [stringSchema().pattern('^[a-z]+$').minLength(2), ['#']],
            'a pattern fast-check cannot generate from': [
                stringSchema().pattern(String.raw`^(a)\1$`),
                ['#'],
            ],
            'an unknown format': [stringSchema().format('made-up'), []],
            'anyOf of exact and inexact parts': [
                customSchema({
                    anyOf: [{ type: 'number' }, { type: 'string', not: { const: '' } }],
                }),
                ['#'],
            ],
            'allOf items twice': [
                customSchema({
                    allOf: [
                        { type: 'array', items: { type: 'number' } },
                        { items: { minimum: 0 } },
                    ],
                }),
                [],
            ],
            'a format beside anything': [
                customSchema({ type: 'string', format: 'date', anyOf: [true] }),
                [],
            ],
            'closed object': [
                objectSchema().properties({ a: numberSchema() }).additionalProperties(false),
                [],
            ],
            'more properties than declared, typed': [
                objectSchema().additionalProperties(numberSchema()).minProperties(2),
                [],
            ],
            'allOf prefix items': [
                customSchema({ allOf: [{ type: 'array' }, { prefixItems: [{ type: 'number' }] }] }),
                [],
            ],
            'allOf of exact parts': [
                customSchema({
                    allOf: [{ type: 'object' }, { properties: { a: { type: 'number' } } }],
                }),
                [],
            ],
        };
        for (const [name, [schema, paths]] of Object.entries(checkedParts)) {
            test(`checks only what it cannot aim true at: ${name}`, async () => {
                const root = schema.toJSON() as SchemaNode;
                const checked = new Set<string>();
                const builder = new Builder({
                    root,
                    validatorFor: (_node, path) => {
                        checked.add(path);
                        return () => true;
                    },
                });
                await fc.sample(builder.build(root, '#'), { numRuns: 50, seed: 42 });
                expect([...checked]).to.have.members(paths);
            });
        }

        test('declared keys are checked against propertyNames while building', async () => {
            const schema = customSchema({
                type: 'object',
                properties: { a: { type: 'number' }, kb: { type: 'number' } },
                propertyNames: { pattern: '^k' },
                additionalProperties: { type: 'number' },
            });
            const root = schema.toJSON() as SchemaNode;
            const validate = compile(schema);
            const checked: string[] = [];
            const builder = new Builder({
                root,
                validatorFor: (node, path) => {
                    checked.push(path);
                    return compile(customSchema(node as Record<string, unknown>));
                },
            });
            const values = await fc.sample(builder.build(root, '#'), { numRuns: 200, seed: 42 });
            for (const value of values) {
                expect(validate(value), JSON.stringify(value)).to.equal(true);
            }
            expect(checked).to.deep.equal(['#/propertyNames']);
        });
    });

    suite('Resolves references', () => {
        const root = {
            $defs: {
                list: { prefixItems: [{ type: 'number' }] },
                resource: { $id: 'https://example.com/a.json', $anchor: 'top' },
                again: { $id: 'https://example.com/a.json', type: 'string' },
                fragment: { $id: '#not-a-resource', type: 'null' },
                text: { const: { $id: 'https://example.com/data.json' } },
                enumerated: { enum: [{ $id: 'https://example.com/enum.json' }] },
                defaulted: { default: { $id: 'https://example.com/default.json' } },
                exemplified: { examples: [{ $id: 'https://example.com/examples.json' }] },
                'a/b~c': { type: 'boolean' },
                dynamic: { $dynamicAnchor: 'dynamic' },
                badAnchors: { anyOf: [{ $anchor: '1starts-with-a-digit' }, { $anchor: 'ends!' }] },
                lists: {
                    allOf: [{ $id: 'https://example.com/allOf.json' }],
                    anyOf: [{ $id: 'https://example.com/anyOf.json' }],
                    oneOf: [{ $id: 'https://example.com/oneOf.json' }],
                    prefixItems: [{ $id: 'https://example.com/prefixItems.json' }],
                    items: [{ $id: 'https://example.com/items.json' }],
                },
                single: {
                    not: { $id: 'https://example.com/not.json' },
                    additionalProperties: { $id: 'https://example.com/additional.json' },
                },
                // Schemas named like keywords whose values are data
                maps: {
                    properties: { const: { $id: 'https://example.com/properties.json' } },
                    patternProperties: { const: { $id: 'https://example.com/pattern.json' } },
                    dependentSchemas: { const: { $id: 'https://example.com/dependent.json' } },
                    definitions: { const: { $id: 'https://example.com/definitions.json' } },
                    $defs: { const: { $id: 'https://example.com/defs.json' } },
                },
            },
        };
        // Some of it is data in keywords the type leaves out, and `items` in its old form, a list
        const index = new SchemaIndex(root as SchemaNode);

        test('pointers into lists', () => {
            expect(index.resolve('#/$defs/list/prefixItems/0', index.rootBase)?.node).to.equal(
                root.$defs.list.prefixItems[0]
            );
        });

        test('pointers with escaped characters', () => {
            expect(index.resolve('#/$defs/a~1b~0c', index.rootBase)?.node).to.equal(
                root.$defs['a/b~c']
            );
        });

        test('anchors in an $id, the first of the same $id winning', () => {
            expect(index.resolve('https://example.com/a.json#top', index.rootBase)?.node).to.equal(
                root.$defs.resource
            );
            expect(index.resolve('https://example.com/a.json', index.rootBase)?.node).to.equal(
                root.$defs.resource
            );
        });

        test('dynamic anchors', () => {
            expect(index.resolve('#dynamic', index.rootBase)?.node).to.equal(root.$defs.dynamic);
        });

        test('$ids in lists of schemas, maps of them and single schemas', () => {
            const { lists, maps, single } = root.$defs;
            const expected: Readonly<Record<string, object>> = {
                'allOf.json': lists.allOf[0]!,
                'anyOf.json': lists.anyOf[0]!,
                'oneOf.json': lists.oneOf[0]!,
                'prefixItems.json': lists.prefixItems[0]!,
                'items.json': lists.items[0]!,
                'not.json': single.not,
                'additional.json': single.additionalProperties,
                'properties.json': maps.properties.const,
                'pattern.json': maps.patternProperties.const,
                'dependent.json': maps.dependentSchemas.const,
                'definitions.json': maps.definitions.const,
                'defs.json': maps.$defs.const,
            };
            for (const [file, node] of Object.entries(expected)) {
                expect(
                    index.resolve(`https://example.com/${file}`, index.rootBase)?.node,
                    file
                ).to.equal(node);
            }
        });

        test('not what is missing or malformed', () => {
            for (const ref of [
                'https://[',
                'https://example.com/missing.json',
                'https://example.com/a.json#missing',
                '#/$defs/missing',
                '#/$defs/%E0%A4%A',
                '#not-a-resource',
                'https://example.com/data.json',
                'https://example.com/enum.json',
                'https://example.com/default.json',
                'https://example.com/examples.json',
                '#1starts-with-a-digit',
                '#ends!',
            ]) {
                expect(index.resolve(ref, index.rootBase), ref).to.equal(null);
            }
        });

        test('booleans keep the base around them', () => {
            expect(index.baseOf(true, 'https://example.com/')).to.equal('https://example.com/');
        });

        test('anything for a reference the validator found some other way', async () => {
            const builder = new Builder({
                root: { $ref: 'https://example.com/elsewhere.json' },
                validatorFor: () => () => true,
            });
            const arbitrary = builder.build({ $ref: 'https://example.com/elsewhere.json' }, '#');
            const values = await fc.sample(arbitrary, { numRuns: 200, seed: 42 });
            const types = new Set(values.map(value => typeof value));
            expect(types.size).to.be.greaterThan(2);
        });
    });

    suite('Reaches what the schema allows', () => {
        test('optional properties are both present and absent', async () => {
            const values = await sample(objectSchema().properties({ a: numberSchema() }));
            expect(new Set(values.map(value => Object.hasOwn(value, 'a')))).to.deep.equal(
                new Set([true, false])
            );
        });

        test('open objects get undeclared properties', async () => {
            const values = await sample(objectSchema().properties({ a: numberSchema() }));
            expect(values.some(value => Object.keys(value).some(key => key !== 'a'))).to.equal(
                true
            );
        });

        test('closed objects do not', async () => {
            const values = await sample(
                objectSchema().properties({ a: numberSchema() }).additionalProperties(false)
            );
            expect(values.every(value => Object.keys(value).every(key => key === 'a'))).to.equal(
                true
            );
        });

        test('every property count maxProperties allows', async () => {
            const values = await sample(
                objectSchema()
                    .properties({ a: numberSchema(), b: numberSchema(), c: numberSchema() })
                    .additionalProperties(false)
                    .maxProperties(2)
            );
            expect(new Set(values.map(value => Object.keys(value).length))).to.deep.equal(
                new Set([0, 1, 2])
            );
        });

        test('keys a closed allOf branch covers by pattern, and no others', async () => {
            const values = await sample(
                customSchema({
                    type: 'object',
                    allOf: [
                        { additionalProperties: false, patternProperties: { '^a': true } },
                        { properties: { ab: { type: 'number' }, b: { type: 'number' } } },
                    ],
                }) as Schema<Record<string, unknown>>
            );
            expect(values.some(value => Object.hasOwn(value, 'ab'))).to.equal(true);
            expect(values.some(value => Object.hasOwn(value, 'b'))).to.equal(false);
        });

        test('lengths across the bounds of a format', async () => {
            const values = await sample(stringSchema().format('uri').minLength(30).maxLength(40));
            const lengths = new Set(values.map(value => value.length));
            expect(lengths.size).to.be.greaterThan(8);
        });

        test('unbounded formats as fast-check generates them', async () => {
            const plain: Readonly<Record<string, fc.Arbitrary<string>>> = {
                byte: fc.base64String(),
                email: fc.emailAddress(),
                hostname: fc.domain(),
                uri: fc.webUrl(),
                'uri-reference': fc.oneof(fc.webUrl(), fc.webPath()),
            };
            for (const [format, arbitrary] of Object.entries(plain)) {
                expect(await sample(stringSchema().format(format)), format).to.deep.equal(
                    await fc.sample(arbitrary, { numRuns: 200, seed: 42 })
                );
            }
        });

        test('every anyOf branch', async () => {
            const values = await sample(mergeSchema().anyOf([numberSchema(), stringSchema()]));
            expect(new Set(values.map(value => typeof value))).to.deep.equal(
                new Set(['number', 'string'])
            );
        });

        test('numbers include everyday integers', async () => {
            const values = await sample(numberSchema());
            expect(
                values.some(value => Number.isSafeInteger(value) && Math.abs(value) < 100)
            ).to.equal(true);
        });

        test('optional properties nested deeper than recursion stops', async () => {
            // Seven levels of `{ p?: ... }` around a number
            let nested: Record<string, unknown> = { type: 'number' };
            for (let level = 0; level < 7; level++) {
                nested = { type: 'object', properties: { p: nested }, additionalProperties: false };
            }
            const depthOf = (value: unknown): number =>
                typeof value === 'object' && value !== null && 'p' in value
                    ? 1 + depthOf(value.p)
                    : 0;
            const values = await fc.sample(makeArbitrary(customSchema(nested)), {
                numRuns: 500,
                seed: 42,
            });
            expect(Math.max(...values.map(value => depthOf(value)))).to.equal(7);
        });

        test('recursion goes more than one level', async () => {
            const values = await sample(tree);
            expect(
                values.some(value => value.children.some(child => child.children.length > 0))
            ).to.equal(true);
        });

        test('recursion through prefix items goes more than one level', async () => {
            const values = await sample(
                customSchema({
                    type: 'array',
                    prefixItems: [{ $ref: '#' }, { type: 'number' }],
                    items: false,
                }) as Schema<unknown[]>
            );
            expect(values.some(value => Array.isArray(value[0]) && value[0].length > 0)).to.equal(
                true
            );
        });

        test('prefix items may stop short, as their type says', async () => {
            const schema = arraySchema(ArraySchema.falseItems)
                .prefixItem(numberSchema())
                .prefixItem(numberSchema());
            expectTypeOf<SchemaType<typeof schema>>().toEqualTypeOf<[number?, number?]>();
            const values = await sample(schema);
            expect(new Set(values.map(value => value.length))).to.deep.equal(new Set([0, 1, 2]));
        });

        test('down to minItems', async () => {
            const schema = arraySchema(ArraySchema.falseItems)
                .prefixItem(numberSchema())
                .prefixItem(numberSchema())
                .minItems(1);
            const values = await sample(schema);
            expect(new Set(values.map(value => value.length))).to.deep.equal(new Set([1, 2]));
        });

        test('both ends of a range of integers or multiples', async () => {
            const ranges: readonly (readonly [Schema<number>, readonly number[]])[] = [
                [numberSchema().type('integer').exclusiveMinimum(0.5).maximum(3.5), [1, 3]],
                [numberSchema().type('integer').minimum(0.5).exclusiveMaximum(3.5), [1, 3]],
                [numberSchema().multipleOf(7).minimum(7).maximum(70), [7, 70]],
                [numberSchema().multipleOf(7).minimum(-70).maximum(-7), [-70, -7]],
                [
                    numberSchema().multipleOf(0.5).exclusiveMinimum(0).exclusiveMaximum(2),
                    [0.5, 1.5],
                ],
            ];
            for (const [schema, ends] of ranges) {
                expect(await sample(schema), JSON.stringify(schema)).to.include.members(ends);
            }
        });

        test('every type when untyped', async () => {
            const typeOf = (value: unknown): string => {
                if (value === null) {
                    return 'null';
                }
                return Array.isArray(value) ? 'array' : typeof value;
            };
            // Anything, and anything merged with `true`
            for (const schema of [mergeSchema(), customSchema({ anyOf: [true] })]) {
                const values = await sample(schema);
                expect(new Set(values.map(value => typeOf(value)))).to.deep.equal(
                    new Set(['array', 'boolean', 'null', 'number', 'object', 'string'])
                );
                expect(values).to.include('');
            }
        });

        test('repeated items without uniqueItems', async () => {
            const values = await sample(
                customSchema({
                    type: 'array',
                    items: { type: 'boolean' },
                    anyOf: [true],
                }) as Schema<boolean[]>
            );
            const hasRepeats = (value: readonly boolean[]): boolean => {
                const distinct = new Set(value);
                return distinct.size < value.length;
            };
            expect(values.some(value => hasRepeats(value))).to.equal(true);
        });

        test('unions deep in nested arrays take every type', async () => {
            // Six levels of arrays, the depth at which recursion would stop
            let nested: Record<string, unknown> = { type: ['null', 'boolean', 'number'] };
            for (let level = 0; level < 6; level++) {
                nested = { type: 'array', items: nested, minItems: 1, maxItems: 2 };
            }
            const leaves = (value: unknown): unknown[] =>
                Array.isArray(value) ? value.flatMap(item => leaves(item)) : [value];
            const values = await sample(customSchema(nested));
            const types = new Set(
                values.flatMap(value =>
                    leaves(value).map(leaf => (leaf === null ? 'null' : typeof leaf))
                )
            );
            expect(types).to.deep.equal(new Set(['boolean', 'null', 'number']));
        });

        test('a few undeclared properties in open objects, more where they are typed', async () => {
            const undeclaredCounts = async (schema: Schema<object>): Promise<Set<number>> => {
                const values = await sample(schema);
                return new Set(values.map(value => Object.keys(value).length));
            };
            expect(Math.max(...(await undeclaredCounts(objectSchema())))).to.equal(3);
            expect(
                Math.max(
                    ...(await undeclaredCounts(objectSchema().additionalProperties(numberSchema())))
                )
            ).to.be.greaterThan(3);
            expect(
                Math.max(
                    ...(await undeclaredCounts(
                        customSchema({
                            type: 'object',
                            patternProperties: { '^x': { type: 'number' } },
                            additionalProperties: false,
                        })
                    ))
                )
            ).to.equal(3);
        });

        test('undeclared keys of any kind', async () => {
            const values = await sample(objectSchema());
            const keys = values.flatMap(value => Object.keys(value));
            expect(keys.some(key => Number.isNaN(Number(key)))).to.equal(true);
        });

        test("enum values of the schema's types, and only those", async () => {
            const values = await sample(
                customSchema({
                    enum: [null, 1, 1.5, 'a', [], {}, true],
                    type: ['null', 'integer', 'array'],
                })
            );
            expect(new Set(values.map(value => JSON.stringify(value)))).to.deep.equal(
                new Set(['null', '1', '[]'])
            );
        });

        test('both sides of an if without then or else', async () => {
            const typesOf = async (schema: Schema<unknown>): Promise<Set<string>> => {
                const values = await sample(schema);
                return new Set(values.map(value => typeof value));
            };
            expect(
                await typesOf(customSchema({ if: { type: 'number' }, else: { type: 'string' } }))
            ).to.deep.equal(new Set(['number', 'string']));
            expect(
                // eslint-disable-next-line unicorn/no-thenable -- JSON Schema's `if` keyword
                await typesOf(customSchema({ if: { type: 'number' }, then: { minimum: 5 } }))
            ).to.include('string');
        });

        test('recursion through optional properties stops at the depth limit', async () => {
            const schema = defineRecursive<object>('Pair', self =>
                objectSchema().properties({ left: self, right: self }).additionalProperties(false)
            );
            const depthOf = (value: object): number =>
                1 + Math.max(0, ...Object.values(value).map(child => depthOf(child as object)));
            const values = await fc.sample(makeArbitrary(schema), { numRuns: 500, seed: 42 });
            const depths = values.map(value => depthOf(value));
            // Four levels of optional properties, then the object without them
            expect(Math.max(...depths)).to.equal(5);
        });

        test('a key with dependent schemas both present and absent', async () => {
            const values = await sample(
                customSchema({
                    type: 'object',
                    properties: { a: { type: 'number' } },
                    dependentSchemas: { a: { required: ['b'] } },
                }) as Schema<Record<string, unknown>>
            );
            expect(new Set(values.map(value => Object.hasOwn(value, 'a')))).to.deep.equal(
                new Set([true, false])
            );
        });

        test('lengths across a minLength and twice it, for a format with no maxLength', async () => {
            const values = await sample(stringSchema().format('hostname').minLength(20));
            const lengths = new Set(
                values.map(value => value.length).filter(length => length <= 40)
            );
            expect(lengths.size).to.be.greaterThan(8);
        });

        test('dates and times across the years written with four digits', async () => {
            const values = await sample(stringSchema().format('date-time'));
            const years = values.map(value => Number(value.slice(0, 4)));
            expect(Math.min(...years)).to.be.lessThan(1000);
            expect(Math.max(...years)).to.be.greaterThan(9000);
        });

        test('durations of everyday sizes', async () => {
            const values = await sample(stringSchema().format('duration'));
            const parts = values.map(value =>
                /^P(?<days>\d+)DT(?<hours>\d+)H(?<minutes>\d+)M$/v.exec(value)!.slice(1).map(Number)
            );
            const most = [0, 1, 2].map(index => Math.max(...parts.map(part => part[index]!)));
            expect(most[0]).to.be.within(900, 999);
            expect(most[1]).to.equal(23);
            expect(most[2]).to.equal(59);
        });

        test('values of the formats the validator does not check', async () => {
            const kinds: Readonly<Record<string, RegExp>> = {
                'idn-hostname': /^[\da-z][\d\-.a-z]*$/iv,
                'idn-email': /^[^@]+@[\da-z][\d\-.a-z]*$/iv,
                iri: /^https?:\/\//v,
            };
            for (const [format, kind] of Object.entries(kinds)) {
                const values = await sample(stringSchema().format(format));
                for (const value of values) {
                    expect(value, format).to.match(kind);
                }
            }
        });

        test('lengthened email addresses within the limits of RFC 5321', async () => {
            const values = [
                ...(await sample(stringSchema().format('email').minLength(300))),
                ...(await sample(stringSchema().format('email').minLength(80).maxLength(80))),
            ];
            for (const value of values) {
                const at = value.lastIndexOf('@');
                const domain = value.slice(at + 1);
                expect(at, value).to.be.at.most(64);
                expect(domain.length, value).to.be.at.most(253);
                for (const label of domain.split('.')) {
                    expect(label.length, value).to.be.at.most(63);
                }
            }
        });

        test('JSON pointers with escaped ~ and /', async () => {
            const values = await sample(stringSchema().format('json-pointer'));
            expect(values.some(value => value.includes('~0'))).to.equal(true);
            expect(values.some(value => value.includes('~1'))).to.equal(true);
        });

        test('base64 for a base64 content encoding', async () => {
            const values = await sample(stringSchema().contentEncoding('base64'));
            for (const value of values) {
                expect(value).to.match(
                    /^(?:[\d+\/A-Za-z]{4})*(?:[\d+\/A-Za-z]{2}==|[\d+\/A-Za-z]{3}=)?$/v
                );
            }
        });
    });

    suite('Aims at what it can only check', () => {
        // How many values the generators offer, on average, for each one a validator accepts
        const attemptsPerValue = async (schema: Schema<unknown>): Promise<number> => {
            const root = schema.toJSON() as SchemaNode;
            let attempts = 0;
            const builder = new Builder({
                root,
                validatorFor: node => {
                    const validate = compile(customSchema(node as Record<string, unknown>));
                    return value => {
                        attempts++;
                        return validate(value);
                    };
                },
            });
            const numRuns = 100;
            await fc.sample(builder.build(root, '#'), { numRuns, seed: 42 });
            return attempts / numRuns;
        };

        // Each with about twice the attempts it takes, which a generator that stopped aiming at
        // the schema would far exceed
        const cases: Readonly<Record<string, readonly [Schema<unknown>, number]>> = {
            'a pattern and maxLength': [stringSchema().pattern('^a+$').maxLength(3), 2],
            'several patterns': [
                stringSchema().startsWith('foo').contains('mid').endsWith('bar'),
                2,
            ],
            'startsWith and a pattern anchored the same way': [
                stringSchema().startsWith('C-').pattern('^C-[A-Z]{3}[0-9]{2}$'),
                2,
            ],
            'endsWith and a pattern anchored at both ends': [
                stringSchema().endsWith('99').pattern('^C-[A-Z]{3}[0-9]{2}$'),
                2,
            ],
            'contains and a pattern anchored at both ends': [
                stringSchema().contains('X').pattern('^C-[A-Z]{3}[0-9]{2}$'),
                12,
            ],
            'a format and startsWith with a hyphen': [
                stringSchema().format('date').startsWith('2024-0'),
                2.5,
            ],
            'a format and two startsWith': [
                stringSchema().format('date').startsWith('2024-0').startsWith('2'),
                2.5,
            ],
            'a format and startsWith': [stringSchema().format('ipv4').startsWith('10.'), 4.5],
            'a format and endsWith': [stringSchema().format('hostname').endsWith('.com'), 2.5],
            'a format, endsWith and maxLength': [
                stringSchema().format('email').endsWith('@company.example').maxLength(30),
                6,
            ],
            'a format and a pattern its values satisfy': [
                stringSchema().format('date').pattern('^[0-9-]+$'),
                1.5,
            ],
            'a format checked by a function and a pattern': [
                stringSchema().format('date-time').pattern('Z$'),
                1.5,
            ],
            'a format and a short maxLength': [stringSchema().format('email').maxLength(12), 2.5],
            'a format and a shorter maxLength': [stringSchema().format('email').maxLength(8), 11],
            'a format past its longest local part': [
                stringSchema().format('email').minLength(300),
                1.5,
            ],
            'a URI between lengths': [stringSchema().format('uri').minLength(30).maxLength(40), 2],
            'a URI of one length': [stringSchema().format('uri').minLength(24).maxLength(24), 2],
            'a hostname one character longer than drawn': [
                stringSchema().format('hostname').minLength(6).maxLength(6),
                6,
            ],
            'a hostname of one length': [
                stringSchema().format('hostname').minLength(24).maxLength(24),
                1.5,
            ],
            'a hostname past one label': [
                stringSchema().format('hostname').minLength(66).maxLength(66),
                1.5,
            ],
            'a hostname near its longest': [stringSchema().format('hostname').minLength(250), 1.5],
            'an email address of one length': [
                stringSchema().format('email').minLength(80).maxLength(80),
                2.5,
            ],
            'a JSON pointer of one length': [
                stringSchema().format('json-pointer').minLength(24).maxLength(24),
                2.5,
            ],
            'a JSON pointer': [
                customSchema({ type: 'string', format: 'json-pointer', not: { const: '' } }),
                2,
            ],
            'a relative JSON pointer between lengths': [
                stringSchema().format('relative-json-pointer').minLength(30).maxLength(40),
                2.5,
            ],
            'base64 between lengths': [
                stringSchema().format('byte').minLength(5).maxLength(12),
                1.5,
            ],
            'a pattern and a long minLength': [stringSchema().pattern('^[a-z]+$').minLength(60), 3],
            'a pattern and a minLength only the largest size reaches': [
                stringSchema().pattern('^[a-z]+$').minLength(300),
                3,
            ],
            'a hostname of several added labels': [
                stringSchema().format('hostname').minLength(200).maxLength(200),
                2,
            ],
            'a format and two endsWith': [
                stringSchema().format('date').endsWith('-15').endsWith('5'),
                2,
            ],
        };
        for (const [name, [schema, most]] of Object.entries(cases)) {
            test(name, async () => {
                expect(await attemptsPerValue(schema)).to.be.at.most(most);
            });
        }

        test('the same values from a seed, however many times the schema is built', async () => {
            // Each aimed by a fixed-seed sample of its candidates
            for (const schema of [
                stringSchema().format('email').maxLength(12),
                stringSchema().startsWith('C-').pattern('^C-[A-Z]{3}[0-9]{2}$'),
            ]) {
                const settings = { numRuns: 50, seed: 42 };
                expect(await fc.sample(makeArbitrary(schema), settings)).to.deep.equal(
                    await fc.sample(makeArbitrary(schema), settings)
                );
            }
        });
    });

    suite('Compares objects with a property named valueOf', () => {
        const named = customSchema<{ valueOf: number }>({
            type: 'object',
            properties: { valueOf: { type: 'integer', minimum: 0, maximum: 3 } },
            required: ['valueOf'],
        });

        test('uniqueItems', async () => {
            // After a prefix, so the validator is what drops the duplicates
            const schema = customSchema<{ valueOf: number }[]>({
                type: 'array',
                prefixItems: [named.toJSON()],
                items: named.toJSON(),
                maxItems: 3,
                uniqueItems: true,
            });
            const values = await sample(schema);

            expect(values.some(value => value.length === 3)).to.equal(true);
            for (const value of values) {
                expect(new Set(value.map(item => canonicalJson(item)))).to.have.property(
                    'size',
                    value.length
                );
            }
        });

        test('const', async () => {
            const values = await sample(
                customSchema<object>({ ...named.toJSON(), not: { const: { valueOf: 1 } } })
            );

            expect(new Set(values.map(value => canonicalJson(value)))).to.include('{"valueOf":2}');
            expect(values).to.not.deep.include({ valueOf: 1 });
        });
    });

    suite('Values are plain JSON', () => {
        test('survive a round trip', async () => {
            const values = await sample(mergeSchema());
            for (const value of values) {
                // eslint-disable-next-line unicorn/prefer-structured-clone -- JSON is the point
                expect(JSON.parse(JSON.stringify(value))).to.deep.equal(value);
            }
        });

        test('no negative zero', async () => {
            const schema = numberSchema().multipleOf(2).minimum(-2).maximum(2);
            const values = await sample(schema);
            expect(values.some(value => Object.is(value, -0))).to.equal(false);
        });
    });

    suite('Shrinks', () => {
        /**
         * The value fast-check shrinks the first value failing a check to.
         *
         * @param arbitrary - source of values
         * @param isValid - the check, failing on some of them
         * @returns the shrunk counterexample, or undefined if every value passed
         */
        const shrunk = async <T>(
            arbitrary: fc.Arbitrary<T>,
            isValid: (value: T) => boolean
        ): Promise<T | undefined> => {
            let counterexample: T | undefined;
            await fc.assert(
                fc.property(arbitrary, value => isValid(value)),
                {
                    seed: 42,
                    // Without the default reporter, a failure is read here rather than thrown
                    noDefaultPlugins: true,
                    plugins: [
                        () => ({
                            onAllRunsComplete: details => {
                                counterexample = details.counterexample?.[0];
                            },
                        }),
                    ],
                }
            );
            return counterexample;
        };

        test('to a smaller value that still validates', async () => {
            const schema = arraySchema(numberSchema().minimum(5)).minItems(1);
            expect(await shrunk(makeArbitrary(schema), value => value.length < 3)).to.have.length(
                3
            );
        });

        test('values given rather than generated', () => {
            const schema = stringSchema().pattern('^a+$').maxLength(3);
            const arbitrary = makeArbitrary(schema);
            expect(arbitrary.canShrinkWithoutContext('aa')).to.equal(true);
            expect(arbitrary.canShrinkWithoutContext('aaaa')).to.equal(false);
        });

        test('through recursion', async () => {
            const counterexample = await shrunk(
                makeArbitrary(tree),
                value => value.children.length === 0
            );
            expect(counterexample?.children).to.have.length(1);
        });

        test('only to values that pass the filter', async () => {
            const arbitrary = filtered(
                fc.integer({ min: 0, max: 100 }),
                value => value % 2 === 1,
                '#'
            );
            // Unfiltered, it would shrink to 50
            expect(await shrunk(arbitrary, value => value < 50)).to.satisfy(
                (value: number) => value % 2 === 1
            );
        });

        test('values given rather than generated, through a lazy arbitrary', () => {
            const arbitrary = new LazyArbitrary(() => fc.constant(1), '#');
            expect(arbitrary.canShrinkWithoutContext(1)).to.equal(true);
        });

        test('unique items to a smaller array still without duplicates', async () => {
            const schema = arraySchema(numberSchema().type('integer'))
                .uniqueItems(true)
                .minItems(2);
            const counterexample = await shrunk(makeArbitrary(schema), value => value.length < 4);
            expect(counterexample).to.have.length(4);
            const distinct = new Set(counterexample);
            expect(distinct.size).to.equal(4);
        });

        test('values given rather than generated, without duplicates', () => {
            const arbitrary = uniqueArray(
                fc.boolean(),
                { minLength: 1, selector: item => item },
                '#'
            );
            expect(arbitrary.canShrinkWithoutContext([true, false])).to.equal(true);
            expect(arbitrary.canShrinkWithoutContext([true, true])).to.equal(false);
        });
    });

    suite('Types', () => {
        test('matches the schema', () => {
            const schema = objectSchema({
                properties: { a: numberSchema(), b: stringSchema() },
                required: ['b'],
            });
            expectTypeOf(makeArbitrary(schema)).toEqualTypeOf<
                fc.Arbitrary<SchemaType<typeof schema>>
            >();
        });
    });

    suite('Fails loudly', () => {
        const nothingMatches: Readonly<Record<string, Schema<unknown>>> = {
            never: neverSchema(),
            'never as a required property': objectSchema({
                properties: { a: neverSchema() },
                required: ['a'],
            }),
            'contradictory bounds': numberSchema().minimum(5).maximum(1),
            'contradictory integer bounds': numberSchema()
                .type('integer')
                .minimum(0.25)
                .maximum(0.75),
            'equal bounds excluded': numberSchema().exclusiveMinimum(1).maximum(1),
            'upper bound excluded': numberSchema().minimum(1).exclusiveMaximum(1),
            'equal bounds past the safe integers excluded': numberSchema()
                .type('integer')
                .exclusiveMinimum(2 ** 60)
                .maximum(2 ** 60),
            'equal bounds past the safe integers with the upper excluded': numberSchema()
                .type('integer')
                .minimum(2 ** 60)
                .exclusiveMaximum(2 ** 60),
            'contradictory bounds past the safe integers': numberSchema()
                .type('integer')
                .minimum(2 ** 61)
                .maximum(2 ** 60),
            'quotient too large for ajv': numberSchema().multipleOf(1).minimum(1e21),
            'contradictory types': mergeSchema().allOf(stringSchema()).allOf(numberSchema()),
            'contradictory lengths': stringSchema().minLength(5).maxLength(1),
            'contradictory items': arraySchema(numberSchema()).minItems(5).maxItems(1),
            'contradictory properties': objectSchema().minProperties(5).maxProperties(1),
            'contradictory enums': mergeSchema()
                .allOf(enumSchema({ enum: [1] }))
                .allOf(enumSchema({ enum: [2] })),
            'enum of the wrong type': customSchema({ enum: ['a'], type: 'number' }),
            'false schema': customSchema({ allOf: [false] }),
            'not everything': customSchema({ not: true }),
            'items that must exist but cannot': customSchema({
                type: 'array',
                items: false,
                minItems: 1,
            }),
            'contains that cannot match': customSchema({ type: 'array', contains: false }),
            'contains with no room': customSchema({
                type: 'array',
                contains: { type: 'number' },
                maxItems: 0,
            }),
            'more required keys than maxProperties': objectSchema({
                properties: { a: numberSchema(), b: numberSchema() },
                required: ['a', 'b'],
            }).maxProperties(1),
            'a required key a closed allOf branch forbids': customSchema({
                type: 'object',
                allOf: [
                    { additionalProperties: false },
                    { properties: { a: { type: 'number' } }, required: ['a'] },
                ],
            }),
            'property names reject a required key': customSchema({
                type: 'object',
                required: ['a'],
                propertyNames: { pattern: '^k' },
            }),
            // Where fast-check's `uniqueArray` retries forever, as it can't reach `minLength`
            'more unique items than null has values': arraySchema(nullSchema())
                .uniqueItems(true)
                .minItems(2),
            'more unique items than an enum has values': arraySchema(
                enumSchema({ enum: ['a', 'b'] })
            )
                .uniqueItems(true)
                .minItems(3),
            'more unique items than an enum has different values': customSchema({
                type: 'array',
                items: { enum: [{ a: 1, b: 2 }, { b: 2, a: 1 }, 'c'] },
                uniqueItems: true,
                minItems: 3,
            }),
            'more unique items than integers in range': arraySchema(
                numberSchema().type('integer').minimum(0).maximum(1)
            )
                .uniqueItems(true)
                .minItems(3),
            'more unique items than multiples in range': arraySchema(
                numberSchema().multipleOf(0.5).exclusiveMinimum(0).exclusiveMaximum(2)
            )
                .uniqueItems(true)
                .minItems(4),
            'more unique items than a union of types has values': arraySchema(
                customSchema({ type: ['null', 'boolean'] })
            )
                .uniqueItems(true)
                .minItems(4),
            'more unique items, after a prefix, than the rest have values': customSchema({
                type: 'array',
                prefixItems: [{ type: 'string' }],
                items: { type: 'boolean' },
                uniqueItems: true,
                minItems: 4,
            }),
        };
        for (const [name, schema] of Object.entries(nothingMatches)) {
            test(`when building: ${name}`, () => {
                expect(() => makeArbitrary(schema)).to.throw(UnsatisfiableSchemaError);
            });
        }

        const tooLarge: Readonly<Record<string, readonly [Schema<unknown>, string]>> = {
            'more properties than the limit': [
                customSchema({ type: 'object', minProperties: 1e20 }),
                'An object of at least 100000000000000000000 is more than the 100000 a generated value holds (at #)',
            ],
            'more items than the limit': [
                customSchema({ type: 'array', minItems: 100_001 }),
                'An array of at least 100001 is more than the 100000 a generated value holds (at #)',
            ],
            'more contained items than the limit': [
                customSchema({ type: 'array', contains: {}, minContains: 1e20 }),
                'An array of at least 100000000000000000000 is more than the 100000 a generated value holds (at #)',
            ],
            'more characters than the limit': [
                customSchema({ type: 'object', properties: { a: { minLength: 1e20 } } }),
                'A string of at least 100000000000000000000 is more than the 100000 a generated value holds (at #/properties/a)',
            ],
            'exactly more characters than the limit': [
                customSchema({ type: 'string', minLength: 1e20, maxLength: 1e20 }),
                'A string of at least 100000000000000000000 is more than the 100000 a generated value holds (at #)',
            ],
        };
        for (const [name, [schema, message]] of Object.entries(tooLarge)) {
            test(`when building: ${name}`, () => {
                expect(() => makeArbitrary(schema)).to.throw(UnsatisfiableSchemaError, message);
            });
        }

        test('a value at the size limit', async () => {
            const arbitrary = makeArbitrary(stringSchema().minLength(100_000));
            const [value] = await fc.sample(arbitrary, { numRuns: 1, seed: 42 });
            expect(value?.length).to.be.at.least(100_000);
        });

        test('a minimum of a type no value has', async () => {
            for (const schema of [
                customSchema({ type: ['null', 'string'], minProperties: 1e20, minItems: 1e20 }),
                customSchema({ type: ['null', 'number'], minLength: 1e20 }),
            ]) {
                const arbitrary = makeArbitrary(schema);
                expect(await fc.sample(arbitrary, { numRuns: 5, seed: 42 })).to.include(null);
            }
        });

        const rarelyMatches: Readonly<Record<string, Schema<unknown>>> = {
            'a pattern random strings miss': stringSchema().pattern('^a$').pattern('^b$'),
            'a backreference, which plain strings miss':
                stringSchema().pattern(String.raw`^(a)\1$`),
            'a lookahead nothing else satisfies': stringSchema().pattern('^(?=z{20}).*$'),
            'a format whose values are never that short': stringSchema()
                .format('uuid')
                .maxLength(10),
            'base64 with no length a multiple of 4': stringSchema()
                .format('byte')
                .minLength(5)
                .maxLength(7),
            'a pattern whose matches are never that short': stringSchema()
                .pattern('^a{20}$')
                .maxLength(10),
            'two contains with room for one item': arraySchema()
                .contains(numberSchema())
                .allOf(arraySchema().contains(stringSchema()))
                .maxItems(1),
            // Where fast-check's `dictionary` retries forever, as it can't reach `minKeys`
            'more properties than names allowed': customSchema({
                type: 'object',
                propertyNames: { enum: ['a', 'b'] },
                minProperties: 3,
            }),
            'more properties than names a pattern matches': customSchema({
                type: 'object',
                patternProperties: { '^[ab]$': { type: 'number' } },
                additionalProperties: false,
                minProperties: 3,
            }),
            'recursion with no way out': defineRecursive<object>('Forever', self =>
                objectSchema({ properties: { next: self }, required: ['next'] })
            ),
            // Where fast-check's `uniqueArray` retries forever, as it can't reach `minLength`
            'more unique items than a pattern has matches': arraySchema(
                stringSchema().pattern('^[ab]$')
            )
                .uniqueItems(true)
                .minItems(3),
            'more unique items than integers in range pass the validator': customSchema({
                type: 'array',
                items: { type: 'integer', minimum: 0, maximum: 3, not: { const: 1 } },
                uniqueItems: true,
                minItems: 4,
            }),
        };
        for (const [name, schema] of Object.entries(rarelyMatches)) {
            test(`when generating: ${name}`, async () => {
                const arbitrary = makeArbitrary(schema);
                await expect(draw(arbitrary, { numRuns: 1, seed: 42 })).to.be.rejectedWith(
                    UnsatisfiableSchemaError
                );
            });
        }

        test('a recursive definition that matches nothing', () => {
            const schema = customSchema({
                type: 'object',
                properties: { a: { $ref: '#/$defs/b' } },
                required: ['a'],
                $defs: { b: { allOf: [{ $ref: '#/$defs/b' }] } },
            });
            expect(() => makeArbitrary(schema)).to.throw(UnsatisfiableSchemaError);
        });

        test('a definition that only matches nothing once built', async () => {
            // `a` holds a reference to `b` before it is known that `b` matches nothing
            const schema = customSchema({
                type: 'object',
                properties: { b: { $ref: '#/$defs/b' }, a: { $ref: '#/$defs/a' } },
                required: ['a'],
                $defs: {
                    a: {
                        type: 'object',
                        properties: { b: { $ref: '#/$defs/b' } },
                        required: ['b'],
                    },
                    b: {
                        type: 'object',
                        properties: { a: { $ref: '#/$defs/a' }, never: false },
                        required: ['never'],
                    },
                },
            });
            const thrown: unknown = await expect(
                draw(makeArbitrary(schema), { numRuns: 200, seed: 42 })
            ).to.be.rejectedWith(
                UnsatisfiableSchemaError,
                /^Recursion never bottoms out \(at #\/properties\/b\//v
            );
            expect(thrown)
                .to.have.property('path')
                .that.matches(/^#\/properties\/b\//v);
        });

        test('error names the part of the schema', async () => {
            const schema = objectSchema({
                properties: { a: stringSchema().pattern('^a$').pattern('^b$') },
                required: ['a'],
            });
            const arbitrary = makeArbitrary(schema);
            const thrown: unknown = await expect(
                draw(arbitrary, { numRuns: 1, seed: 42 })
            ).to.be.rejectedWith(UnsatisfiableSchemaError);
            expect(thrown).to.have.property('path', '#/properties/a');
        });

        const responsibleParts: Readonly<Record<string, readonly [Schema<unknown>, string]>> = {
            'a nested property': [
                objectSchema({
                    properties: {
                        a: objectSchema({
                            properties: {
                                b: arraySchema(numberSchema().minimum(5).maximum(1)).minItems(1),
                            },
                            required: ['b'],
                        }),
                    },
                    required: ['a'],
                }),
                '#/properties/a/properties/b/items',
            ],
            'propertyNames rejecting a required key': [
                customSchema({ type: 'object', required: ['a'], propertyNames: { pattern: '^k' } }),
                '#/propertyNames',
            ],
            'a prefix item that stops the array short': [
                customSchema({
                    type: 'array',
                    prefixItems: [{ type: 'number' }, false],
                    minItems: 2,
                }),
                '#/prefixItems/1',
            ],
            contains: [customSchema({ type: 'array', contains: false }), '#/contains'],
            'contains that no item can match': [
                customSchema({
                    type: 'array',
                    items: { type: 'number' },
                    contains: { type: 'string' },
                }),
                '#/contains',
            ],
            'contains with neither a tuple item to match nor any after': [
                customSchema({
                    type: 'array',
                    prefixItems: [{ type: 'number' }, false],
                    contains: { type: 'string' },
                }),
                '#/prefixItems/1',
            ],
            'more contained items than there are places': [
                tupleSchema().prefixItem(stringSchema()).contains(stringSchema()).minContains(2),
                '#',
            ],
            'an enum of the wrong type in a property': [
                objectSchema({
                    properties: { a: customSchema({ enum: ['a'], type: 'number' }) },
                    required: ['a'],
                }),
                '#/properties/a',
            ],
            'anyOf branches failing on different parts': [
                objectSchema({
                    properties: {
                        a: mergeSchema().anyOf([
                            objectSchema({ properties: { b: neverSchema() }, required: ['b'] }),
                            objectSchema({ properties: { c: neverSchema() }, required: ['c'] }),
                        ]),
                    },
                    required: ['a'],
                }),
                '#/properties/a',
            ],
            'anyOf branches failing on the same part': [
                objectSchema({
                    properties: {
                        a: mergeSchema().anyOf([
                            objectSchema({ properties: { b: neverSchema() }, required: ['b'] }),
                            objectSchema({
                                properties: { b: neverSchema() },
                                required: ['b'],
                            }).minProperties(1),
                        ]),
                    },
                    required: ['a'],
                }),
                '#/properties/a/properties/b',
            ],
            'a definition reached first where it is optional': [
                customSchema({
                    type: 'object',
                    properties: { a: { $ref: '#/$defs/never' }, b: { $ref: '#/$defs/never' } },
                    required: ['b'],
                    $defs: { never: { type: 'array', items: false, minItems: 1 } },
                }),
                '#/properties/b/items',
            ],
        };
        for (const [name, [schema, path]] of Object.entries(responsibleParts)) {
            test(`error names the part responsible: ${name}`, () => {
                expect(() => makeArbitrary(schema))
                    .to.throw(UnsatisfiableSchemaError)
                    .with.property('path', path);
            });
        }

        test('too few distinct items names uniqueItems', () => {
            const schema = objectSchema({
                properties: { a: arraySchema(booleanSchema()).uniqueItems(true).minItems(3) },
                required: ['a'],
            });
            expect(() => makeArbitrary(schema))
                .to.throw(UnsatisfiableSchemaError)
                .with.property('path', '#/properties/a/uniqueItems');
        });

        test('too few distinct items found says how many draws found them', async () => {
            const schema = objectSchema({
                properties: {
                    a: arraySchema(stringSchema().pattern('^[ab]$')).uniqueItems(true).minItems(3),
                },
                required: ['a'],
            });
            const thrown: unknown = await expect(
                draw(makeArbitrary(schema), { numRuns: 1, seed: 42 })
            ).to.be.rejectedWith(
                UnsatisfiableSchemaError,
                /^Found 2 distinct items in \d+ draws, 3 needed: the last 1000 found nothing new \(at #\/properties\/a\/uniqueItems\)$/v
            );
            expect(thrown).to.have.property('path', '#/properties/a/uniqueItems');
            // Both items first, then the 1000 that found nothing new
            expect(thrown)
                .to.have.property('message')
                .that.satisfies(
                    (message: string) =>
                        Number(/in (?<draws>\d+) draws/v.exec(message)?.groups?.draws) >= 1002
                );
        });

        test('too few distinct items among many gives up after more draws', async () => {
            const schema = arraySchema(stringSchema().pattern('^[a-z]{2}$'))
                .uniqueItems(true)
                .minItems(677);
            await expect(draw(makeArbitrary(schema), { numRuns: 1, seed: 42 })).to.be.rejectedWith(
                UnsatisfiableSchemaError,
                // 16 times as many draws in a row as items found, plus one
                /^Found 676 distinct items in \d+ draws, 677 needed: the last 10832 found nothing new/v
            );
        });

        test('every value of a range as unique items, whatever the seed', async function (this: Context) {
            // 50 arrays of 1001 items
            this.timeout(10_000);
            // Finding the last few of 1001 values takes over 1000 draws for some seeds
            const schema = arraySchema(numberSchema().type('integer').minimum(0).maximum(1000))
                .uniqueItems(true)
                .minItems(1001);
            for (let seed = 1; seed <= 50; seed++) {
                const [value] = await fc.sample(makeArbitrary(schema), { numRuns: 1, seed });
                const distinct = new Set(value);
                expect(distinct.size, `seed ${seed}`).to.equal(1001);
            }
        });

        test('as many unique items as a union of types has values', async () => {
            const schema = arraySchema(customSchema({ type: ['null', 'boolean'] }))
                .uniqueItems(true)
                .minItems(3);
            const values = await sample(schema);
            for (const value of values) {
                expect(value).to.have.members([null, false, true]);
            }
        });

        test('unique items of a branch with too few values come from another', async () => {
            const schema = mergeSchema().anyOf([
                arraySchema(booleanSchema()).uniqueItems(true).minItems(3),
                stringSchema(),
            ]);
            const values = await sample(schema);
            for (const value of values) {
                expect(value).to.be.a('string');
            }
        });

        test('unique items with no static count of values', async () => {
            const schema = arraySchema(customSchema({ type: ['boolean', 'string'] }))
                .uniqueItems(true)
                .minItems(3);
            const values = await sample(schema);
            for (const value of values) {
                const distinct = new Set(value);
                expect(distinct.size).to.equal(value.length);
            }
        });

        test('just enough distinct items', async () => {
            const schema = arraySchema(booleanSchema()).uniqueItems(true).minItems(2);
            const values = await fc.sample(makeArbitrary(schema), { numRuns: 20, seed: 42 });
            for (const value of values) {
                expect(value).to.have.members([false, true]);
            }
        });

        test('errors share a base class', () => {
            expect(() => makeArbitrary(neverSchema()))
                .to.throw(JuniperArbitraryError, 'Nothing can match this schema (at #)')
                .with.property('name', 'UnsatisfiableSchemaError');
        });

        test('contradictory lengths past the size limit say nothing matches', () => {
            expect(() =>
                makeArbitrary(customSchema({ type: 'string', minLength: 1e20, maxLength: 1 }))
            ).to.throw(UnsatisfiableSchemaError, 'Nothing can match this schema (at #)');
        });

        test('undeclared keys propertyNames leaves no room for', async () => {
            const schema = customSchema({
                type: 'object',
                properties: { a: {} },
                propertyNames: { enum: ['a'] },
                minProperties: 2,
            });
            const thrown: unknown = await expect(
                draw(makeArbitrary(schema), { numRuns: 1, seed: 42 })
            ).to.be.rejectedWith(UnsatisfiableSchemaError);
            expect(thrown).to.have.property('path', '#/propertyNames');
        });

        test('a reference outside the schema', () => {
            expect(() => makeArbitrary(stringSchema().ref('other.json#/a')))
                .to.throw(UnsupportedSchemaError)
                .with.property('name', 'UnsupportedSchemaError');
        });

        test('gives up after 1000 rejected values in a row', async () => {
            let attempts = 0;
            const arbitrary = filtered(
                fc.constant(1),
                () => {
                    attempts++;
                    return false;
                },
                '#/a'
            );
            const thrown: unknown = await expect(
                draw(arbitrary, { numRuns: 1, seed: 42 })
            ).to.be.rejectedWith(UnsatisfiableSchemaError);
            expect(thrown).to.have.property(
                'message',
                'No valid value found in 1000 attempts (at #/a)'
            );
            expect(attempts).to.equal(1000);
        });

        test('recursion that never bottoms out', async () => {
            const arbitrary = new LazyArbitrary(() => {
                throw new RangeError('Maximum call stack size exceeded');
            }, '#/a');
            const thrown: unknown = await expect(
                draw(arbitrary, { numRuns: 1, seed: 42 })
            ).to.be.rejectedWith(UnsatisfiableSchemaError);
            expect(thrown).to.have.property('message', 'Recursion never bottoms out (at #/a)');
        });

        test('other errors pass through a lazy arbitrary as they are', async () => {
            const error = new UnsupportedSchemaError('inner', '#/b');
            const arbitrary = new LazyArbitrary(() => {
                throw error;
            }, '#/a');
            await expect(draw(arbitrary, { numRuns: 1, seed: 42 })).to.be.rejectedWith(error);
        });

        test('a schema the meta-schema rejects', () => {
            expect(() => makeArbitrary(customSchema({ minLength: -1 }))).to.throw(
                UnsupportedSchemaError,
                'Schema does not compile: schema is invalid: data/minLength must be >= 0'
            );
        });

        test('a reference to something missing', () => {
            const schema = objectSchema().properties({ a: stringSchema().ref('#/$defs/missing') });
            expect(() => makeArbitrary(schema)).to.throw(UnsupportedSchemaError);
        });
    });

    suite('Canonical JSON', () => {
        test('sorts keys, at any depth', () => {
            expect(canonicalJson({ b: [1, { d: null, c: 'x' }], a: true })).to.equal(
                '{"a":true,"b":[1,{"c":"x","d":null}]}'
            );
        });

        test('tells arrays from objects and items apart', () => {
            expect(canonicalJson([1, 23])).to.equal('[1,23]');
            expect(canonicalJson({ 0: 1 })).to.equal('{"0":1}');
            expect(canonicalJson([])).to.equal('[]');
        });
    });

    suite('JSON equality', () => {
        test('compares by value, whatever the order of keys', () => {
            expect(
                isJsonEqual({ a: [1, { b: null }], c: 'x' }, { c: 'x', a: [1, { b: null }] })
            ).to.equal(true);
            expect(
                isJsonEqual({ valueOf: 1, toString: {} }, { toString: {}, valueOf: 1 })
            ).to.equal(true);
        });

        const different: Readonly<Record<string, readonly [unknown, unknown]>> = {
            'an object and null': [{}, null],
            'null and an object': [null, {}],
            'an object and a primitive': [{}, 1],
            'a primitive and an object': [1, {}],
            'an array and an object': [[1], { 0: 1 }],
            'a longer array': [[1], [1, 2]],
            'items in another order': [
                [1, 2],
                [2, 1],
            ],
            'another key': [{ a: 1 }, { b: 1 }],
            'an inherited key': [{ constructor: 1 }, { a: 1 }],
            'another value': [{ a: { b: 1 } }, { a: { b: '1' } }],
        };
        for (const [name, [a, b]] of Object.entries(different)) {
            test(`tells apart ${name}`, () => {
                expect(isJsonEqual(a, b)).to.equal(false);
            });
        }
    });

    suite('Scalar values', () => {
        test('generate as fast-check binary strings do', async () => {
            const settings = { numRuns: 200, seed: 42 };
            expect(await fc.sample(fc.string({ unit: scalarValue }), settings)).to.deep.equal(
                await fc.sample(fc.string({ unit: 'binary' }), settings)
            );
        });

        test('unmap code points either side of the surrogates', () => {
            for (const value of ['\0', 'a', '\u{D7FF}', '\u{E000}', '😀', '\u{10FFFF}']) {
                expect(scalarValue.canShrinkWithoutContext(value), value).to.equal(true);
            }
        });

        test('do not unmap anything else', () => {
            for (const value of ['', 'ab', '\u{D800}', '\u{DFFF}', 1, undefined]) {
                expect(scalarValue.canShrinkWithoutContext(value), String(value)).to.equal(false);
            }
        });

        test('shrink a value given, last to the one before it, past the surrogates', () => {
            const shrunk = [...scalarValue.shrink('\u{E001}', undefined)].map(({ value }) => value);
            expect(shrunk.at(-1)).to.equal('\u{E000}');
        });
    });

    suite('Unconstrained strings', () => {
        // The share of a fixed sample of strings matching a pattern
        const share = async (pattern: RegExp): Promise<number> => {
            const values = await fc.sample(makeArbitrary(stringSchema()), {
                numRuns: 1000,
                seed: 42,
            });
            return values.filter(value => pattern.test(value)).length / values.length;
        };

        test('often hold punctuation that escaping trips on', async () => {
            expect(await share(/[",]/v)).to.be.greaterThan(0.03);
        });

        test('are six in ten printable ASCII characters and one in ten control characters', async () => {
            const characters = await fc.sample(stringUnit, { numRuns: 10_000, seed: 42 });
            const shareOf = (pattern: RegExp): number =>
                characters.filter(character => pattern.test(character)).length / characters.length;
            expect(shareOf(/^[\u{20}-\u{7E}]$/v)).to.be.within(0.55, 0.65);
            expect(shareOf(/^\p{Cc}$/v)).to.be.within(0.05, 0.15);
        });

        test('shrink printable characters through printable characters, to a space', () => {
            const shrunk = [...stringUnit.shrink('b', undefined)].map(({ value }) => value);
            expect(shrunk[0]).to.equal(' ');
            for (const value of shrunk) {
                expect(value).to.match(/^[\u{20}-\u{7E}]$/v);
            }
            expect([...stringUnit.shrink(' ', undefined)]).to.deep.equal([]);
        });

        test('shrink a character given, last to the one before it', () => {
            const before: Readonly<Record<string, string>> = {
                b: 'a',
                '\u{1}': '\0',
                '\t': '\b',
                é: 'è',
                '\u{E001}': '\u{E000}',
                '😀': '\u{1F5FF}',
            };
            for (const [value, previous] of Object.entries(before)) {
                const shrunk = [...stringUnit.shrink(value, undefined)].map(
                    shrinkValue => shrinkValue.value
                );
                expect(shrunk.at(-1), value).to.equal(previous);
            }
        });

        test('hold control characters', async () => {
            expect(await share(/\p{Cc}/v)).to.be.greaterThan(0.1);
        });

        test('still reach past the Basic Multilingual Plane', async () => {
            expect(await share(/[\u{10000}-\u{10FFFF}]/v)).to.be.greaterThan(0.3);
        });

        test('unmap every kind of character', () => {
            const characters = [
                ' ',
                ',',
                '~',
                '\0',
                '\t',
                '\u{1F}',
                '\u{7F}',
                'é',
                '\u{E000}',
                '😀',
            ];
            for (const value of characters) {
                expect(stringUnit.canShrinkWithoutContext(value), value).to.equal(true);
            }
        });

        test('do not unmap anything else', () => {
            for (const value of ['', 'ab', '\u{D800}', 1, undefined]) {
                expect(stringUnit.canShrinkWithoutContext(value), String(value)).to.equal(false);
            }
        });
    });
});
