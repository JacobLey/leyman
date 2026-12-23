/* eslint-disable no-template-curly-in-string -- expected types are TypeScript source, with template literal types */
import { expect } from '@leyman/expect';
import { genever, GeneverInvalidSchemaError, GeneverStrictModeError } from 'genever';
import { suite, test } from 'mocha-chain';
import { expectGenerated } from '#test/lib/expect-generated.js';
import { jsDoc } from '#test/lib/js-doc.js';
import { typeCheck } from '#test/lib/type-check.js';

suite('objects', () => {
    test('properties and required', () => {
        expectGenerated(
            {
                type: 'object',
                properties: { a: { type: 'string' }, b: { type: 'number' } },
                required: ['a'],
            },
            { Schema: '{ a: string; b?: number }' }
        );
    });

    suite('a required key may be declared by any schema of the same value', () => {
        const base = {
            type: 'object',
            properties: { id: { type: 'string' }, note: { type: 'string' } },
        };
        const tightened = '{ id: string; note?: string }';

        test('by a $ref in an allOf beside it', () => {
            expectGenerated(
                {
                    allOf: [
                        { $ref: '#/$defs/Base' },
                        {
                            type: 'object',
                            properties: { a: { type: 'number' } },
                            required: ['id', 'a'],
                        },
                    ],
                    $defs: { Base: base },
                },
                {
                    Schema: '{ id: string; note?: string; a: number }',
                    Base: '{ id?: string; note?: string }',
                }
            );
        });

        test('by a $ref beside it, which also gives the type', () => {
            for (const schema of [
                { $ref: '#/$defs/Base', required: ['id'] },
                { allOf: [{ $ref: '#/$defs/Base' }, { required: ['id'] }] },
                { allOf: [{ required: ['id'] }, { $ref: '#/$defs/Base' }] },
                { allOf: [{ $ref: '#/$defs/Base' }], required: ['id'] },
                {
                    allOf: [
                        { allOf: [{ $ref: '#/$defs/Base' }] },
                        { allOf: [{ required: ['id'] }] },
                    ],
                },
            ]) {
                expectGenerated(
                    { ...schema, $defs: { Base: base } },
                    { Schema: tightened, Base: '{ id?: string; note?: string }' }
                );
            }
        });

        test('by a member of an anyOf or oneOf, which give the type together', () => {
            for (const keyword of ['anyOf', 'oneOf']) {
                expectGenerated(
                    {
                        [keyword]: [
                            { type: 'object', properties: { id: { type: 'string' } } },
                            { type: 'object', properties: { id: { type: 'number' } } },
                        ],
                        required: ['id'],
                    },
                    { Schema: '{ id: string } | { id: number }' }
                );
            }
        });

        test('by a then or else', () => {
            expectGenerated(
                {
                    type: 'object',
                    properties: { kind: { type: 'string' } },
                    required: ['kind', 'id'],
                    if: { properties: { kind: { const: 'a' } } },
                    then: { properties: { id: { type: 'string' } } },
                    else: { properties: { id: { type: 'number' } } },
                },
                { Schema: '{ kind: "a"; id: string } | { kind: string; id: number }' }
            );
        });

        test('by an additionalProperties schema', () => {
            expectGenerated(
                { type: 'object', additionalProperties: { type: 'string' }, required: ['a'] },
                { Schema: '{ a: string } & Record<string, string>' }
            );
        });

        test('by the patternProperties that match it', () => {
            expectGenerated(
                {
                    type: 'object',
                    patternProperties: {
                        '^x-': { type: ['string', 'number'] },
                        '^x-[a-z]+$': { type: ['number', 'null'] },
                        '^y$': { type: 'boolean' },
                    },
                    additionalProperties: { type: 'null' },
                    required: ['x-a', 'y', 'z'],
                },
                {
                    Schema: '{ "x-a": number; y: boolean; z: null } & Record<`x-${string}`, string | number> & Record<string, string | number | boolean | null>',
                }
            );
        });

        test('by a pattern of a schema in allOf', () => {
            const generated = genever({
                type: 'object',
                allOf: [{ patternProperties: { '^x-': { type: 'string' } } }],
                required: ['x-a'],
            });
            for (const [value, errorCount] of [
                [{ 'x-a': 'a' }, 0],
                [{ 'x-a': 1 }, 1],
                [{ 'x-b': 'b' }, 1],
            ] as const) {
                const errors = typeCheck({
                    'generated.ts': generated,
                    'value.ts': [
                        "import type { Schema } from './generated.js';",
                        `export const value: Schema = ${JSON.stringify(value)};`,
                    ].join('\n'),
                });
                expect(errors).to.have.lengthOf(errorCount);
            }
        });

        test('unless nothing declares it', () => {
            for (const schema of [
                { $ref: '#/$defs/Base' },
                { allOf: [{ $ref: '#/$defs/Base' }] },
                { patternProperties: { '^x-': true } },
                { additionalProperties: true },
                { additionalProperties: {} },
                // Declared, but only for values that don't have to be valid
                { not: { properties: { b: true } } },
                { if: { properties: { b: true } } },
                // It allows only its own keys
                {
                    additionalProperties: false,
                    allOf: [{ properties: { b: { type: 'string' } } }],
                },
            ]) {
                expect(() =>
                    genever({ type: 'object', required: ['b'], ...schema, $defs: { Base: base } })
                ).to.throw(
                    GeneverStrictModeError,
                    'Required property "b" is not in "properties" (at #/required)'
                );
            }
        });

        test('of a schema that refers to itself', () => {
            expect(() =>
                genever({
                    $ref: '#/$defs/A',
                    $defs: {
                        A: { type: 'object', anyOf: [{ $ref: '#/$defs/B' }], required: ['b'] },
                        B: { anyOf: [{ $ref: '#/$defs/A' }, { $ref: '#/$defs/Base' }] },
                        Base: base,
                    },
                })
            ).to.throw(GeneverStrictModeError, 'Required property "b" is not in "properties"');
        });

        test('unless what would declare it is invalid', () => {
            for (const schema of [
                { patternProperties: { '(': true } },
                { allOf: [{ $ref: '#/$defs/Missing' }] },
            ]) {
                expect(() => genever({ type: 'object', required: ['b'], ...schema })).to.throw(
                    GeneverStrictModeError,
                    'Required property "b" is not in "properties" (at #/required)'
                );
            }
        });
    });

    suite('a keyword without a type has that of a reference beside it', () => {
        test('of several', () => {
            expectGenerated(
                {
                    allOf: [{ $ref: '#/$defs/A' }, { minLength: 1 }],
                    $defs: { A: { type: ['string', 'null'] } },
                },
                { Schema: 'string | null', A: 'string | null' }
            );
        });

        test('nullable included', () => {
            expectGenerated(
                {
                    allOf: [{ $ref: '#/$defs/A' }, { minLength: 1 }],
                    $defs: { A: { type: 'string', nullable: true } },
                },
                { Schema: 'string | null', A: 'string | null' },
                { openApi30: true }
            );
        });

        test('unless the reference has none', () => {
            for (const referenced of [
                { description: 'Any value' },
                { type: 'text' },
                { type: [] },
                { $ref: '#/$defs/A' },
                { anyOf: [{ type: 'string' }, true] },
            ]) {
                expect(() =>
                    genever({ $ref: '#/$defs/A', minLength: 1, $defs: { A: referenced } })
                ).to.throw(
                    GeneverStrictModeError,
                    '"minLength" only applies to type "string", but the schema has no type (at #/minLength)'
                );
            }
        });
    });

    test('a pattern of every key applies to the keys propertyNames lists', () => {
        expectGenerated(
            {
                type: 'object',
                propertyNames: { enum: ['a', 'b'] },
                patternProperties: { '.*': { type: 'string' } },
                additionalProperties: { type: 'number' },
            },
            { Schema: '{ a?: string; b?: string }' }
        );
    });

    test('property names that are not identifiers', () => {
        expectGenerated(
            {
                type: 'object',
                properties: { 'a-b': { type: 'string' }, '1': { type: 'number' } },
                required: ['a-b'],
            },
            { Schema: '{ "a-b": string; "1"?: number }' }
        );
    });

    test('false property can not be set', () => {
        expectGenerated({ type: 'object', properties: { a: false } }, { Schema: '{ a?: never }' });
    });

    test('no properties is any object', () => {
        expectGenerated({ type: 'object' }, { Schema: 'Record<string, unknown>' });
    });

    test('no properties allowed', () => {
        expectGenerated(
            { type: 'object', additionalProperties: false },
            { Schema: 'Record<string, never>' }
        );
    });

    suite('additionalProperties', () => {
        test('true', () => {
            expectGenerated(
                {
                    type: 'object',
                    properties: { a: { type: 'string' } },
                    additionalProperties: true,
                },
                { Schema: '{ a?: string; [key: string]: unknown }' }
            );
        });

        test('false', () => {
            expectGenerated(
                {
                    type: 'object',
                    properties: { a: { type: 'string' } },
                    additionalProperties: false,
                },
                { Schema: '{ a?: string }' }
            );
        });

        suite('a schema no value is valid for allows no other key, as false does', () => {
            const neverSchemas = {
                'not {}': { not: {} },
                'not true': { not: true },
                'contradicting keywords': { type: 'string', enum: [1] },
            };
            for (const [name, additionalProperties] of Object.entries(neverSchemas)) {
                test(name, () => {
                    expectGenerated(
                        {
                            type: 'object',
                            properties: { a: { type: 'string' } },
                            required: ['a'],
                            additionalProperties,
                        },
                        { Schema: '{ a: string }' },
                        { strict: false }
                    );
                });
            }

            test('with openObjects', () => {
                expectGenerated(
                    {
                        type: 'object',
                        properties: { a: { type: 'string' } },
                        additionalProperties: { not: {} },
                    },
                    { Schema: '{ a?: string }' },
                    { openObjects: true }
                );
            });

            test('without properties', () => {
                expectGenerated(
                    { type: 'object', additionalProperties: { not: {} } },
                    { Schema: 'Record<string, never>' }
                );
            });
        });

        test('schema', () => {
            expectGenerated(
                { type: 'object', additionalProperties: { type: 'number' } },
                { Schema: 'Record<string, number>' }
            );
        });

        test('schema with properties of another type', () => {
            expectGenerated(
                {
                    type: 'object',
                    properties: { a: { type: 'string' } },
                    required: ['a'],
                    additionalProperties: { type: 'number' },
                },
                { Schema: '{ a: string } & Record<string, number | string>' }
            );
        });
    });

    suite('patternProperties', () => {
        test('prefix', () => {
            expectGenerated(
                { type: 'object', patternProperties: { '^x-': { type: 'string' } } },
                { Schema: 'Record<`x-${string}`, string>' }
            );
        });

        test('any pattern, beside other keys, which may hold anything', () => {
            expectGenerated(
                { type: 'object', patternProperties: { '^[a-z]+$': { type: 'string' } } },
                { Schema: 'Record<string, unknown>' }
            );
            expectGenerated(
                {
                    type: 'object',
                    properties: { A: { type: 'number' } },
                    patternProperties: { '^[a-z]+$': { type: 'string' } },
                },
                { Schema: '{ A?: number; [key: string]: unknown }' }
            );
        });

        test('any pattern, with no other keys allowed', () => {
            expectGenerated(
                {
                    type: 'object',
                    patternProperties: { '^[a-z]+$': { type: 'string' } },
                    additionalProperties: false,
                },
                { Schema: 'Record<string, string>' }
            );
        });

        test('any pattern also allows the values of the other keys', () => {
            // TypeScript applies its index signature to them too
            expectGenerated(
                {
                    type: 'object',
                    properties: { name: { type: 'string' } },
                    required: ['name'],
                    patternProperties: {
                        '^[a-z]+_id$': { type: 'integer' },
                        '^[a-z]+_on$': { type: 'boolean' },
                        '^x-': { type: 'null' },
                        '^_[a-z]*$': false,
                    },
                    additionalProperties: false,
                },
                {
                    Schema: '{ name: string } & Record<`x-${string}`, null> & Record<string, string | number | boolean | null>',
                }
            );
        });

        test('any pattern, closed by unevaluatedProperties', () => {
            expectGenerated(
                {
                    type: 'object',
                    properties: { name: { type: 'string' } },
                    patternProperties: { '^[a-z]+_id$': { type: 'integer' } },
                    unevaluatedProperties: false,
                },
                { Schema: '{ name?: string } & Record<string, string | number>' }
            );
        });

        suite('a pattern of every key leaves no other keys', () => {
            for (const pattern of ['', '^', '.*', '^.*$', '.+', '^.+$', '^.*', '.*$', '$']) {
                test(`"${pattern}"`, () => {
                    for (const options of [{}, { openObjects: true }]) {
                        expectGenerated(
                            {
                                type: 'object',
                                properties: { a: { type: 'string' } },
                                patternProperties: {
                                    [pattern]: { type: ['string', 'number'] },
                                    'x+': { type: 'number' },
                                },
                            },
                            { Schema: '{ a?: string } & Record<string, string | number>' },
                            options
                        );
                    }
                });
            }

            test('unlike one of only the empty key', () => {
                expectGenerated(
                    { type: 'object', patternProperties: { '^$': { type: 'string' } } },
                    { Schema: 'Record<string, unknown>' }
                );
            });

            test('false allows no keys', () => {
                expectGenerated(
                    { type: 'object', patternProperties: { '.*': false } },
                    { Schema: 'Record<string, never>' }
                );
            });

            test('with an additionalProperties schema', () => {
                expectGenerated(
                    {
                        type: 'object',
                        patternProperties: { '.*': { type: 'string' } },
                        additionalProperties: { type: 'number' },
                    },
                    { Schema: 'Record<string, string>' }
                );
            });
        });

        test('any pattern with an additionalProperties schema', () => {
            expectGenerated(
                {
                    type: 'object',
                    patternProperties: { '^[a-z]+$': { type: 'string' } },
                    additionalProperties: { type: 'number' },
                },
                { Schema: 'Record<string, number | string>' }
            );
        });

        test('exact key is a property', () => {
            expectGenerated(
                { type: 'object', patternProperties: { '^abc$': { type: 'string' } } },
                { Schema: '{ abc?: string }' }
            );
        });

        test('with additionalProperties true', () => {
            expectGenerated(
                {
                    type: 'object',
                    patternProperties: { '^x-': { type: 'string' } },
                    additionalProperties: true,
                },
                { Schema: 'Record<string, unknown> & Record<`x-${string}`, string>' }
            );
        });

        test('of anything, with additionalProperties true', () => {
            expectGenerated(
                {
                    type: 'object',
                    patternProperties: { '^[a-z]+$': true },
                    additionalProperties: true,
                },
                { Schema: 'Record<string, unknown>' }
            );
        });

        test('with additionalProperties and no properties', () => {
            expectGenerated(
                {
                    type: 'object',
                    patternProperties: { '^x-': { type: 'string' } },
                    additionalProperties: { type: 'number' },
                },
                { Schema: 'Record<`x-${string}`, string> & Record<string, number | string>' }
            );
        });

        test('with additionalProperties', () => {
            expectGenerated(
                {
                    type: 'object',
                    properties: { a: { type: 'boolean' } },
                    patternProperties: { '^x-': { type: 'string' } },
                    additionalProperties: { type: 'number' },
                },
                {
                    Schema: '{ a?: boolean } & Record<`x-${string}`, string> & Record<string, boolean | number | string>',
                }
            );
        });
    });

    suite('propertyNames', () => {
        test('pattern narrows the keys', () => {
            expectGenerated(
                {
                    type: 'object',
                    propertyNames: { pattern: '^x-' },
                    additionalProperties: { type: 'number' },
                },
                { Schema: 'Record<`x-${string}`, number>' }
            );
        });

        test('enum names the keys', () => {
            expectGenerated(
                {
                    type: 'object',
                    properties: { a: { type: 'string' } },
                    propertyNames: { enum: ['a', 'b', 'c'] },
                    additionalProperties: { type: 'number' },
                },
                { Schema: '{ a?: string; b?: number; c?: number }' }
            );
        });

        test('a key of enum that a pattern matches has its values', () => {
            expectGenerated(
                {
                    type: 'object',
                    patternProperties: { '^x-': { type: 'string' } },
                    propertyNames: { enum: ['x-a', 'y'] },
                    additionalProperties: { type: 'number' },
                },
                {
                    Schema: '{ "x-a"?: number | string; y?: number } & Record<`x-${string}`, string>',
                }
            );
        });

        test('a key of enum that patterns end with or contain has their values', () => {
            expectGenerated(
                {
                    type: 'object',
                    patternProperties: { a$: { type: 'boolean' }, b: { type: 'null' } },
                    propertyNames: { enum: ['ab', 'ca'] },
                    additionalProperties: { type: 'string' },
                },
                {
                    Schema: '{ ab?: string | null; ca?: string | boolean } & Record<`${string}a`, boolean> & Record<`${string}b${string}`, null>',
                }
            );
        });

        test('a key of enum may match a pattern of any key', () => {
            expectGenerated(
                {
                    type: 'object',
                    patternProperties: { '[a-z]{2}': { type: 'number' } },
                    propertyNames: { enum: ['x1'] },
                    additionalProperties: { type: 'string' },
                },
                { Schema: '{ x1?: number | string }' }
            );
        });

        test('a pattern of any key gives way to the keys of propertyNames', () => {
            expectGenerated(
                {
                    type: 'object',
                    patternProperties: { '[a-z]{2}': { type: 'number' } },
                    propertyNames: { pattern: '^x' },
                    additionalProperties: { type: 'string' },
                },
                { Schema: 'Record<`x${string}`, number | string>' }
            );
        });

        test('other constraints allow any key', () => {
            expectGenerated(
                {
                    type: 'object',
                    propertyNames: { maxLength: 3, allOf: [{ pattern: '^a' }, { pattern: 'b$' }] },
                    additionalProperties: true,
                },
                { Schema: 'Record<string, unknown>' }
            );
        });

        test('true allows any key', () => {
            expectGenerated(
                { type: 'object', propertyNames: true, additionalProperties: { type: 'number' } },
                { Schema: 'Record<string, number>' }
            );
        });

        test('false allows no keys', () => {
            expectGenerated(
                { type: 'object', propertyNames: false, additionalProperties: { type: 'number' } },
                { Schema: 'Record<string, never>' }
            );
        });

        test('without additionalProperties', () => {
            expectGenerated(
                { type: 'object', properties: { a: true }, propertyNames: { pattern: '^a' } },
                { Schema: '{ a?: unknown }' }
            );
        });
    });

    suite('required', () => {
        test('required inherited from a parent', () => {
            expectGenerated(
                {
                    type: 'object',
                    properties: { a: { type: 'string' } },
                    allOf: [{ required: ['a'] }],
                },
                { Schema: '{ a: string }' }
            );
        });

        test('required without a property is unknown', () => {
            expectGenerated(
                { type: 'object', required: ['a'] },
                { Schema: '{ a: unknown }' },
                { strict: false }
            );
        });
    });

    suite('dependents', () => {
        test('dependentRequired', () => {
            expectGenerated(
                {
                    type: 'object',
                    properties: { a: { type: 'string' }, b: { type: 'number' } },
                    dependentRequired: { a: ['b'] },
                },
                { Schema: '{ a?: string; b?: number } & ({ a?: never } | { b: number })' }
            );
        });

        test('dependentRequired on an undeclared property', () => {
            expectGenerated(
                {
                    type: 'object',
                    properties: { a: { type: 'string' } },
                    dependentRequired: { a: ['b'] },
                },
                { Schema: '{ a?: string } & ({ a?: never } | { b: unknown })' }
            );
        });

        test('dependentRequired naming a property twice', () => {
            expectGenerated(
                { type: 'object', properties: {}, dependentRequired: { a: ['b', 'b'] } },
                { Schema: 'Record<string, unknown> & ({ a?: never } | { b: unknown })' }
            );
        });

        test('dependentSchemas', () => {
            expectGenerated(
                {
                    type: 'object',
                    properties: { a: { type: 'string' }, b: { type: 'number' } },
                    dependentSchemas: { a: { required: ['b'] } },
                },
                { Schema: '{ a?: string; b?: number } & ({ a?: never } | { b: number })' }
            );
        });

        test('dependencies (draft 7)', () => {
            expectGenerated(
                {
                    type: 'object',
                    properties: {
                        a: { type: 'string' },
                        b: { type: 'number' },
                        c: { type: 'boolean' },
                    },
                    dependencies: { a: ['b'], c: { required: ['a'] } },
                },
                {
                    Schema: '{ a?: string; b?: number; c?: boolean } & ({ a?: never } | { b: number }) & ({ c?: never } | { a: string })',
                }
            );
        });

        test('only dependents', () => {
            expectGenerated(
                { type: 'object', dependentRequired: { a: [] } },
                { Schema: 'Record<string, unknown> & ({ a?: never } | {})' }
            );
        });

        suite('of a closed object', () => {
            test('can not add a key additionalProperties false rejects', () => {
                // JSON-Schema-Test-Suite's additionalProperties.json, with a type
                expectGenerated(
                    {
                        type: 'object',
                        properties: { foo2: {} },
                        dependentSchemas: { foo2: { properties: { bar: {} } } },
                        additionalProperties: false,
                    },
                    { Schema: '{ foo2?: unknown } & ({ foo2?: never } | {})' }
                );
            });

            test('requiring a key it rejects can not apply, outside strict mode', () => {
                expectGenerated(
                    {
                        type: 'object',
                        properties: { a: {} },
                        dependentSchemas: { a: { properties: { b: {} }, required: ['b'] } },
                        additionalProperties: false,
                    },
                    { Schema: '{ a?: never }' },
                    { strict: false }
                );
            });

            test('of a key it rejects, or never valid already, pass strict mode', () => {
                expectGenerated(
                    {
                        type: 'object',
                        properties: { a: {} },
                        dependentRequired: { b: ['c'] },
                        dependentSchemas: { a: false },
                        additionalProperties: false,
                    },
                    { Schema: '{ a?: never }' }
                );
            });

            test('keep the keys of its patterns', () => {
                expectGenerated(
                    {
                        type: 'object',
                        properties: { a: { type: 'string' } },
                        patternProperties: { '^x-': { type: 'number' } },
                        dependentSchemas: {
                            a: { properties: { 'x-1': { type: 'number' }, y: {} } },
                        },
                        additionalProperties: false,
                    },
                    {
                        Schema: '{ a?: string; [key: `x-${string}`]: number } & ({ a?: never } | { "x-1"?: number })',
                    }
                );
            });

            test('of anyOf and allOf, in each member', () => {
                expectGenerated(
                    {
                        $defs: { D: { type: 'object', properties: { c: {} } } },
                        type: 'object',
                        properties: { a: {}, b: {} },
                        dependentSchemas: {
                            a: {
                                anyOf: [
                                    { properties: { c: {} }, required: ['c'] },
                                    { properties: { b: { type: 'string' } } },
                                ],
                            },
                            b: { allOf: [{ properties: { c: {} } }, { $ref: '#/$defs/D' }] },
                        },
                        additionalProperties: false,
                    },
                    {
                        // Written out, as the closed object drops the key of the type `$ref` names
                        Schema: '{ a?: unknown; b?: unknown } & ({ a?: never } | { b?: string }) & ({ b?: never } | {})',
                        D: '{ c?: unknown }',
                    }
                );
            });

            test('can not require a key unevaluatedProperties false rejects, outside strict mode', () => {
                expectGenerated(
                    {
                        type: 'object',
                        properties: { a: {} },
                        dependentRequired: { a: ['b'] },
                        unevaluatedProperties: false,
                    },
                    { Schema: '{ a?: never }' },
                    { strict: false }
                );
            });

            test('may require a key of an allOf member, which unevaluatedProperties allows', () => {
                expectGenerated(
                    {
                        type: 'object',
                        allOf: [{ properties: { b: {} } }],
                        properties: { a: {} },
                        dependentRequired: { a: ['b'] },
                        unevaluatedProperties: false,
                    },
                    { Schema: '{ a?: unknown; b?: unknown } & ({ a?: never } | { b: unknown })' }
                );
            });
        });
    });

    suite('unevaluatedProperties false', () => {
        test('closes the object, as additionalProperties false does', () => {
            expectGenerated(
                {
                    type: 'object',
                    properties: { a: { type: 'string' } },
                    unevaluatedProperties: false,
                },
                { Schema: '{ a?: string }' }
            );
        });

        test('without properties, allows no key', () => {
            expectGenerated(
                { type: 'object', unevaluatedProperties: false },
                { Schema: 'Record<string, never>' }
            );
        });

        // With openObjects, as only an open object's index signature tells it from a closed one
        for (const unevaluatedProperties of [{ not: {} }, { not: true }]) {
            test(`${JSON.stringify(unevaluatedProperties)} closes the object, as false does`, () => {
                expectGenerated(
                    {
                        type: 'object',
                        properties: { a: { type: 'string' } },
                        unevaluatedProperties,
                    },
                    { Schema: '{ a?: string }' },
                    { openObjects: true }
                );
            });
        }

        for (const keyword of ['additionalProperties', 'unevaluatedProperties']) {
            test(`allows the keys of a member whose ${keyword} no value is valid for, which are all it allows`, () => {
                expectGenerated(
                    {
                        $defs: {
                            D: {
                                type: 'object',
                                properties: { a: { type: 'string' } },
                                [keyword]: { not: {} },
                            },
                        },
                        type: 'object',
                        properties: { b: { type: 'number' } },
                        $ref: '#/$defs/D',
                        unevaluatedProperties: false,
                    },
                    { Schema: '{ a?: string }', D: '{ a?: string }' },
                    { openObjects: true }
                );
            });
        }

        test('allows the keys of allOf members and references', () => {
            expectGenerated(
                {
                    $defs: { C: { type: 'object', properties: { c: { type: 'boolean' } } } },
                    type: 'object',
                    allOf: [
                        { properties: { a: { type: 'string' } } },
                        true,
                        { $ref: '#/$defs/C' },
                        { $ref: '#/$defs/C' },
                    ],
                    properties: { b: { type: 'number' } },
                    unevaluatedProperties: false,
                },
                { Schema: '{ a?: string; b?: number } & C', C: '{ c?: boolean }' }
            );
        });

        test('without properties of its own, allows the keys of allOf members', () => {
            expectGenerated(
                {
                    type: 'object',
                    allOf: [{ properties: { a: { type: 'string' } } }],
                    unevaluatedProperties: false,
                },
                { Schema: '{ a?: string }' }
            );
        });

        const undecided = {
            anyOf: { anyOf: [{ properties: { b: true } }, { required: [] }] },
            oneOf: { oneOf: [{ properties: { b: true } }, { required: [] }] },
            if: { if: { properties: { b: true } } },
            dependentSchemas: { dependentSchemas: { b: { properties: { c: true } } } },
            'a schema in dependencies': { dependencies: { b: { properties: { c: true } } } },
            'additionalProperties of a member': { allOf: [{ additionalProperties: true }] },
            'unevaluatedProperties of a member': { allOf: [{ unevaluatedProperties: true }] },
            'anyOf of a referenced schema': { $ref: '#/$defs/D' },
        };
        for (const [name, keywords] of Object.entries(undecided)) {
            test(`stays open beside ${name}, which evaluates keys only for some values`, () => {
                // With openObjects, as only an open object's index signature tells it from a closed one
                const generated = genever(
                    {
                        $defs: { D: { anyOf: [{ properties: { b: true } }, { required: [] }] } },
                        type: 'object',
                        properties: { a: { type: 'string' } },
                        unevaluatedProperties: false,
                        ...keywords,
                    },
                    { openObjects: true, strict: false }
                );
                expect(
                    typeCheck({
                        'generated.ts': generated,
                        'value.ts': [
                            "import type { Schema } from './generated.js';",
                            // A literal, as TypeScript checks it for keys a type without an index signature lacks
                            'export const schema: Schema = { a: "x", z: 1 };',
                        ].join('\n'),
                    }),
                    generated
                ).to.deep.equal([]);
            });
        }

        suite('stays open beside patternProperties of a member, whose keys it allows', () => {
            const schema = {
                type: 'object',
                properties: { a: { type: 'string' } },
                allOf: [{ patternProperties: { '^x-': { type: 'number' } } }],
                unevaluatedProperties: false,
            };

            test('keeping the pattern', () => {
                expectGenerated(schema, {
                    Schema: '{ a?: string } & Record<`x-${string}`, number>',
                });
            });

            test('with openObjects, accepting a key of the pattern', () => {
                expect(
                    typeCheck({
                        'generated.ts': genever(schema, { openObjects: true }),
                        'value.ts': [
                            "import type { Schema } from './generated.js';",
                            'const value = { "x-b": 1 };',
                            'export const schema: Schema = value;',
                        ].join('\n'),
                    })
                ).to.deep.equal([]);
            });
        });

        test('a $ref it can not resolve fails as the $ref', () => {
            expect(() =>
                genever({ type: 'object', $ref: '#/$defs/Missing', unevaluatedProperties: false })
            ).to.throw(GeneverInvalidSchemaError);
        });
    });

    suite('documentation', () => {
        const documented = {
            type: 'object',
            title: 'Root',
            description: 'Multiple\nlines, and a */ comment end',
            properties: {
                old: { type: 'string', deprecated: true },
                described: { type: 'string', description: 'Described' },
                constrained: {
                    type: 'string',
                    format: 'email',
                    minLength: 3,
                    pattern: '^[a-z]+$',
                    default: 'abc',
                    examples: ['def', 'ghi'],
                },
                wrongTypes: { type: 'string', title: 42, description: false },
            },
        };
        const source = genever(documented);

        test('compiles', () => {
            expect(typeCheck({ 'generated.ts': source })).to.deep.equal([]);
        });

        test('title and description', () => {
            expect(jsDoc(source, 'Schema')).to.deep.equal({
                description: 'Root\n\nMultiple\nlines, and a *\\/ comment end',
                tags: [],
            });
        });

        test('deprecated', () => {
            expect(jsDoc(source, 'Schema', 'old')).to.deep.equal({
                description: undefined,
                tags: [{ name: 'deprecated', text: undefined }],
            });
        });

        test('a title alone', () => {
            expect(jsDoc(genever({ type: 'string', title: 'Titled' }), 'Schema')).to.deep.equal({
                description: 'Titled',
                tags: [],
            });
        });

        test('description of a property', () => {
            expect(jsDoc(source, 'Schema', 'described')).to.have.property(
                'description',
                'Described'
            );
        });

        test('constraints, default and examples are tags', () => {
            expect(jsDoc(source, 'Schema', 'constrained')).to.deep.equal({
                description: undefined,
                tags: [
                    { name: 'format', text: '"email"' },
                    { name: 'minLength', text: '3' },
                    { name: 'pattern', text: '"^[a-z]+$"' },
                    { name: 'default', text: '"abc"' },
                    { name: 'example', text: '"def"' },
                    { name: 'example', text: '"ghi"' },
                ],
            });
        });

        test('annotations of the wrong type are left out', () => {
            expect(jsDoc(source, 'Schema', 'wrongTypes')).to.equal(undefined);
        });

        test('OpenAPI example', () => {
            const openApi = genever({ type: 'string', example: 'abc' }, { openApi30: true });

            expect(jsDoc(openApi, 'Schema')).to.deep.equal({
                description: undefined,
                tags: [{ name: 'example', text: '"abc"' }],
            });
        });
    });
});
