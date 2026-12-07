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
import { canonicalJson } from '#internal/lib/json.js';
import { SchemaIndex } from '#internal/lib/refs.js';
import { scalarValue, stringUnit } from '#internal/lib/strings.js';

const sample = <T>(schema: Schema<T>): T[] =>
    fc.sample(makeArbitrary(schema), { numRuns: 200, seed: 42 });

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

const expectAllValid = (schema: Schema<unknown>): void => {
    const validate = compile(schema);
    for (const value of sample(schema)) {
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
        };

        for (const [name, schema] of Object.entries(cases)) {
            test(name, () => {
                expectAllValid(schema);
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
            test(`format ${format}`, () => {
                expectAllValid(stringSchema().format(format));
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
                test(`format ${format} of ${name}`, () => {
                    expectAllValid(
                        stringSchema().format(format).minLength(minLength).maxLength(maxLength)
                    );
                });
            }
        }
        test('format hostname one character longer than drawn', () => {
            expectAllValid(stringSchema().format('hostname').minLength(6).maxLength(6));
        });
        test('format hostname near its longest', () => {
            expectAllValid(stringSchema().format('hostname').minLength(250));
        });
        test('format email past its longest local part', () => {
            expectAllValid(stringSchema().format('email').minLength(300));
        });

        // A hyphen 3rd and 4th marks an A-label (`xn--`), which RFC 5891 §4.2.3.1 keeps out of
        // IDN hostnames unless it is one. juniper-validator's tests check these values in full.
        const domainsOf: readonly (readonly [string, (value: string) => string])[] = [
            ['idn-hostname', value => value],
            ['idn-email', value => value.slice(value.lastIndexOf('@') + 1)],
        ];
        for (const [format, domainOf] of domainsOf) {
            test(`format ${format} without hyphens 3rd and 4th in a label`, function (this: Context) {
                // Thousands of values, as about 1 in 1000 drawn has them
                this.timeout(10_000);
                const schema = stringSchema().format(format);
                const values = fc.sample(makeArbitrary(schema), { numRuns: 5000, seed: 7 });
                for (const value of values) {
                    const labels = domainOf(value).split('.');
                    expect(
                        labels.filter(label => label.slice(2, 4) === '--'),
                        value
                    ).to.deep.equal([]);
                }
            });
            test(`format ${format} lengthened without hyphens 3rd and 4th in a label`, function (this: Context) {
                this.timeout(10_000);
                const schema = stringSchema().format(format).minLength(6).maxLength(100);
                const values = fc.sample(makeArbitrary(schema), { numRuns: 1000, seed: 7 });
                for (const value of values) {
                    const labels = domainOf(value).split('.');
                    expect(
                        labels.filter(label => label.slice(2, 4) === '--'),
                        value
                    ).to.deep.equal([]);
                }
            });
        }

        test('numbers at any magnitude', () => {
            fc.assert(
                fc.property(
                    fc.double({ min: -1e30, max: 1e30, noNaN: true }),
                    fc.constantFrom(null, 1, 3, 0.5, 1e20),
                    fc.boolean(),
                    (minimum, multipleOf, isInteger) => {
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
                        const values = fc.sample(makeArbitrary(schema), 20);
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
        };
        for (const [name, schema] of Object.entries(cases)) {
            test(name, () => {
                const root = schema.toJSON() as SchemaNode;
                const builder = new Builder({ root, validatorFor: () => () => true });
                const arbitrary = builder.build(root, '#');
                const validate = compile(schema);
                const values = fc.sample(arbitrary, { numRuns: 200, seed: 42 });
                for (const value of values) {
                    expect(validate(value), JSON.stringify(value)).to.equal(true);
                }
            });
        }

        test('declared keys are checked against propertyNames while building', () => {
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
            const values = fc.sample(builder.build(root, '#'), { numRuns: 200, seed: 42 });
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
            },
        } satisfies SchemaNode;
        const index = new SchemaIndex(root);

        test('pointers into lists', () => {
            expect(index.resolve('#/$defs/list/prefixItems/0', index.rootBase)?.node).to.equal(
                root.$defs.list.prefixItems[0]
            );
        });

        test('anchors in an $id, the first of the same $id winning', () => {
            expect(index.resolve('https://example.com/a.json#top', index.rootBase)?.node).to.equal(
                root.$defs.resource
            );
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
            ]) {
                expect(index.resolve(ref, index.rootBase), ref).to.equal(null);
            }
        });

        test('booleans keep the base around them', () => {
            expect(index.baseOf(true, 'https://example.com/')).to.equal('https://example.com/');
        });

        test('anything for a reference the validator found some other way', () => {
            const builder = new Builder({
                root: { $ref: 'https://example.com/elsewhere.json' },
                validatorFor: () => () => true,
            });
            const arbitrary = builder.build({ $ref: 'https://example.com/elsewhere.json' }, '#');
            const types = new Set(
                fc.sample(arbitrary, { numRuns: 200, seed: 42 }).map(value => typeof value)
            );
            expect(types.size).to.be.greaterThan(2);
        });
    });

    suite('Reaches what the schema allows', () => {
        test('optional properties are both present and absent', () => {
            const values = sample(objectSchema().properties({ a: numberSchema() }));
            expect(new Set(values.map(value => Object.hasOwn(value, 'a')))).to.deep.equal(
                new Set([true, false])
            );
        });

        test('open objects get undeclared properties', () => {
            const values = sample(objectSchema().properties({ a: numberSchema() }));
            expect(values.some(value => Object.keys(value).some(key => key !== 'a'))).to.equal(
                true
            );
        });

        test('closed objects do not', () => {
            const values = sample(
                objectSchema().properties({ a: numberSchema() }).additionalProperties(false)
            );
            expect(values.every(value => Object.keys(value).every(key => key === 'a'))).to.equal(
                true
            );
        });

        test('every property count maxProperties allows', () => {
            const values = sample(
                objectSchema()
                    .properties({ a: numberSchema(), b: numberSchema(), c: numberSchema() })
                    .additionalProperties(false)
                    .maxProperties(2)
            );
            expect(new Set(values.map(value => Object.keys(value).length))).to.deep.equal(
                new Set([0, 1, 2])
            );
        });

        test('keys a closed allOf branch covers by pattern, and no others', () => {
            const values = sample(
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

        test('lengths across the bounds of a format', () => {
            const values = sample(stringSchema().format('uri').minLength(30).maxLength(40));
            const lengths = new Set(values.map(value => value.length));
            expect(lengths.size).to.be.greaterThan(8);
        });

        test('unbounded formats as fast-check generates them', () => {
            const plain: Readonly<Record<string, fc.Arbitrary<string>>> = {
                byte: fc.base64String(),
                email: fc.emailAddress(),
                hostname: fc.domain(),
                uri: fc.webUrl(),
                'uri-reference': fc.oneof(fc.webUrl(), fc.webPath()),
            };
            for (const [format, arbitrary] of Object.entries(plain)) {
                expect(sample(stringSchema().format(format)), format).to.deep.equal(
                    fc.sample(arbitrary, { numRuns: 200, seed: 42 })
                );
            }
        });

        test('every anyOf branch', () => {
            const values = sample(mergeSchema().anyOf([numberSchema(), stringSchema()]));
            expect(new Set(values.map(value => typeof value))).to.deep.equal(
                new Set(['number', 'string'])
            );
        });

        test('numbers include everyday integers', () => {
            const values = sample(numberSchema());
            expect(
                values.some(value => Number.isSafeInteger(value) && Math.abs(value) < 100)
            ).to.equal(true);
        });

        test('optional properties nested deeper than recursion stops', () => {
            // Seven levels of `{ p?: ... }` around a number
            let nested: Record<string, unknown> = { type: 'number' };
            for (let level = 0; level < 7; level++) {
                nested = { type: 'object', properties: { p: nested }, additionalProperties: false };
            }
            const depthOf = (value: unknown): number =>
                typeof value === 'object' && value !== null && 'p' in value
                    ? 1 + depthOf(value.p)
                    : 0;
            const values = fc.sample(makeArbitrary(customSchema(nested)), {
                numRuns: 500,
                seed: 42,
            });
            expect(Math.max(...values.map(value => depthOf(value)))).to.equal(7);
        });

        test('recursion goes more than one level', () => {
            const values = sample(tree);
            expect(
                values.some(value => value.children.some(child => child.children.length > 0))
            ).to.equal(true);
        });

        test('recursion through prefix items goes more than one level', () => {
            const values = sample(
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

        test('prefix items may stop short, as their type says', () => {
            const schema = arraySchema(ArraySchema.falseItems)
                .prefixItem(numberSchema())
                .prefixItem(numberSchema());
            expectTypeOf<SchemaType<typeof schema>>().toEqualTypeOf<[number?, number?]>();
            expect(new Set(sample(schema).map(value => value.length))).to.deep.equal(
                new Set([0, 1, 2])
            );
        });

        test('down to minItems', () => {
            const schema = arraySchema(ArraySchema.falseItems)
                .prefixItem(numberSchema())
                .prefixItem(numberSchema())
                .minItems(1);
            expect(new Set(sample(schema).map(value => value.length))).to.deep.equal(
                new Set([1, 2])
            );
        });
    });

    suite('Values are plain JSON', () => {
        test('survive a round trip', () => {
            for (const value of sample(mergeSchema())) {
                // eslint-disable-next-line unicorn/prefer-structured-clone -- JSON is the point
                expect(JSON.parse(JSON.stringify(value))).to.deep.equal(value);
            }
        });

        test('no negative zero', () => {
            const schema = numberSchema().multipleOf(2).minimum(-2).maximum(2);
            expect(sample(schema).some(value => Object.is(value, -0))).to.equal(false);
        });
    });

    suite('Shrinks', () => {
        test('to a smaller value that still validates', () => {
            const schema = arraySchema(numberSchema().minimum(5)).minItems(1);
            const failure = fc.check(
                fc.property(makeArbitrary(schema), value => value.length < 3),
                { seed: 42 }
            );
            expect(failure.counterexample?.[0]).to.have.length(3);
        });

        test('values given rather than generated', () => {
            const schema = stringSchema().pattern('^a+$').maxLength(3);
            const arbitrary = makeArbitrary(schema);
            expect(arbitrary.canShrinkWithoutContext('aa')).to.equal(true);
            expect(arbitrary.canShrinkWithoutContext('aaaa')).to.equal(false);
        });

        test('through recursion', () => {
            const failure = fc.check(
                fc.property(makeArbitrary(tree), value => value.children.length === 0),
                { seed: 42 }
            );
            expect(failure.counterexample?.[0]?.children).to.have.length(1);
        });

        test('only to values that pass the filter', () => {
            const arbitrary = filtered(
                fc.integer({ min: 0, max: 100 }),
                value => value % 2 === 1,
                '#'
            );
            const failure = fc.check(
                fc.property(arbitrary, value => value < 50),
                { seed: 42 }
            );
            // Unfiltered, it would shrink to 50
            expect(failure.counterexample?.[0]).to.satisfy((value: number) => value % 2 === 1);
        });

        test('values given rather than generated, through a lazy arbitrary', () => {
            const arbitrary = new LazyArbitrary(() => fc.constant(1), '#');
            expect(arbitrary.canShrinkWithoutContext(1)).to.equal(true);
        });

        test('unique items to a smaller array still without duplicates', () => {
            const schema = arraySchema(numberSchema().type('integer'))
                .uniqueItems(true)
                .minItems(2);
            const failure = fc.check(
                fc.property(makeArbitrary(schema), value => value.length < 4),
                { seed: 42 }
            );
            const [counterexample] = failure.counterexample ?? [];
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
        };
        for (const [name, [schema, message]] of Object.entries(tooLarge)) {
            test(`when building: ${name}`, () => {
                expect(() => makeArbitrary(schema)).to.throw(UnsatisfiableSchemaError, message);
            });
        }

        test('a value at the size limit', () => {
            const arbitrary = makeArbitrary(stringSchema().minLength(100_000));
            const [value] = fc.sample(arbitrary, { numRuns: 1, seed: 42 });
            expect(value?.length).to.be.at.least(100_000);
        });

        test('a minimum of a type no value has', () => {
            const arbitrary = makeArbitrary(
                customSchema({ type: ['null', 'string'], minProperties: 1e20, minItems: 1e20 })
            );
            expect(fc.sample(arbitrary, { numRuns: 5, seed: 42 })).to.include(null);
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
            test(`when generating: ${name}`, () => {
                const arbitrary = makeArbitrary(schema);
                expect(() => fc.sample(arbitrary, { numRuns: 1, seed: 42 })).to.throw(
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

        test('a definition that only matches nothing once built', () => {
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
            expect(() => fc.sample(makeArbitrary(schema), { numRuns: 200, seed: 42 })).to.throw(
                UnsatisfiableSchemaError
            );
        });

        test('error names the part of the schema', () => {
            const schema = objectSchema({
                properties: { a: stringSchema().pattern('^a$').pattern('^b$') },
                required: ['a'],
            });
            const arbitrary = makeArbitrary(schema);
            expect(() => fc.sample(arbitrary, { numRuns: 1, seed: 42 }))
                .to.throw(UnsatisfiableSchemaError)
                .with.property('path', '#/properties/a');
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

        test('too few distinct items found says how many draws found them', () => {
            const schema = objectSchema({
                properties: {
                    a: arraySchema(stringSchema().pattern('^[ab]$')).uniqueItems(true).minItems(3),
                },
                required: ['a'],
            });
            const sampling = (): unknown =>
                fc.sample(makeArbitrary(schema), { numRuns: 1, seed: 42 });
            expect(sampling)
                .to.throw(
                    UnsatisfiableSchemaError,
                    /^Found 2 distinct items in \d+ draws, 3 needed: the last 1000 found nothing new \(at #\/properties\/a\/uniqueItems\)$/v
                )
                .with.property('path', '#/properties/a/uniqueItems');
            // Both items first, then the 1000 that found nothing new
            expect(sampling)
                .to.throw()
                .with.property('message')
                .that.satisfies(
                    (message: string) =>
                        Number(/in (?<draws>\d+) draws/v.exec(message)?.groups?.draws) >= 1002
                );
        });

        test('too few distinct items among many gives up after more draws', () => {
            const schema = arraySchema(stringSchema().pattern('^[a-z]{2}$'))
                .uniqueItems(true)
                .minItems(677);
            expect(() => fc.sample(makeArbitrary(schema), { numRuns: 1, seed: 42 })).to.throw(
                UnsatisfiableSchemaError,
                // 16 times as many draws in a row as items found, plus one
                /^Found 676 distinct items in \d+ draws, 677 needed: the last 10832 found nothing new/v
            );
        });

        test('every value of a range as unique items, whatever the seed', function (this: Context) {
            // 50 arrays of 1001 items
            this.timeout(10_000);
            // Finding the last few of 1001 values takes over 1000 draws for some seeds
            const schema = arraySchema(numberSchema().type('integer').minimum(0).maximum(1000))
                .uniqueItems(true)
                .minItems(1001);
            for (let seed = 1; seed <= 50; seed++) {
                const [value] = fc.sample(makeArbitrary(schema), { numRuns: 1, seed });
                const distinct = new Set(value);
                expect(distinct.size, `seed ${seed}`).to.equal(1001);
            }
        });

        test('as many unique items as a union of types has values', () => {
            const schema = arraySchema(customSchema({ type: ['null', 'boolean'] }))
                .uniqueItems(true)
                .minItems(3);
            for (const value of sample(schema)) {
                expect(value).to.have.members([null, false, true]);
            }
        });

        test('unique items of a branch with too few values come from another', () => {
            const schema = mergeSchema().anyOf([
                arraySchema(booleanSchema()).uniqueItems(true).minItems(3),
                stringSchema(),
            ]);
            for (const value of sample(schema)) {
                expect(value).to.be.a('string');
            }
        });

        test('unique items with no static count of values', () => {
            const schema = arraySchema(customSchema({ type: ['boolean', 'string'] }))
                .uniqueItems(true)
                .minItems(3);
            for (const value of sample(schema)) {
                const distinct = new Set(value);
                expect(distinct.size).to.equal(value.length);
            }
        });

        test('just enough distinct items', () => {
            const schema = arraySchema(booleanSchema()).uniqueItems(true).minItems(2);
            const values = fc.sample(makeArbitrary(schema), { numRuns: 20, seed: 42 });
            for (const value of values) {
                expect(value).to.have.members([false, true]);
            }
        });

        test('errors share a base class', () => {
            expect(() => makeArbitrary(neverSchema()))
                .to.throw(JuniperArbitraryError)
                .with.property('name', 'UnsatisfiableSchemaError');
        });

        test('a reference outside the schema', () => {
            expect(() => makeArbitrary(stringSchema().ref('other.json#/a')))
                .to.throw(UnsupportedSchemaError)
                .with.property('name', 'UnsupportedSchemaError');
        });

        test('gives up after 1000 rejected values in a row', () => {
            let attempts = 0;
            const arbitrary = filtered(
                fc.constant(1),
                () => {
                    attempts++;
                    return false;
                },
                '#/a'
            );
            expect(() => fc.sample(arbitrary, { numRuns: 1, seed: 42 }))
                .to.throw(UnsatisfiableSchemaError)
                .with.property('message', 'No valid value found in 1000 attempts (at #/a)');
            expect(attempts).to.equal(1000);
        });

        test('recursion that never bottoms out', () => {
            const arbitrary = new LazyArbitrary(() => {
                throw new RangeError('Maximum call stack size exceeded');
            }, '#/a');
            expect(() => fc.sample(arbitrary, { numRuns: 1, seed: 42 }))
                .to.throw(UnsatisfiableSchemaError)
                .with.property('message', 'Recursion never bottoms out (at #/a)');
        });

        test('other errors pass through a lazy arbitrary as they are', () => {
            const error = new UnsupportedSchemaError('inner', '#/b');
            const arbitrary = new LazyArbitrary(() => {
                throw error;
            }, '#/a');
            expect(() => fc.sample(arbitrary, { numRuns: 1, seed: 42 })).to.throw(error);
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

    suite('Scalar values', () => {
        test('generate as fast-check binary strings do', () => {
            const settings = { numRuns: 200, seed: 42 };
            expect(fc.sample(fc.string({ unit: scalarValue }), settings)).to.deep.equal(
                fc.sample(fc.string({ unit: 'binary' }), settings)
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
    });

    suite('Unconstrained strings', () => {
        // The share of a fixed sample of strings matching a pattern
        const share = (pattern: RegExp): number => {
            const values = fc.sample(makeArbitrary(stringSchema()), { numRuns: 1000, seed: 42 });
            return values.filter(value => pattern.test(value)).length / values.length;
        };

        test('often hold punctuation that escaping trips on', () => {
            expect(share(/[",]/v)).to.be.greaterThan(0.03);
        });

        test('hold control characters', () => {
            expect(share(/\p{Cc}/v)).to.be.greaterThan(0.1);
        });

        test('still reach past the Basic Multilingual Plane', () => {
            expect(share(/[\u{10000}-\u{10FFFF}]/v)).to.be.greaterThan(0.3);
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
