/* eslint-disable no-template-curly-in-string -- expected types are TypeScript source, with template literal types */
import { expect } from '@leyman/expect';
import { genever } from 'genever';
import { suite, test } from 'mocha-chain';
import { expectGenerated } from '#test/lib/expect-generated.js';
import { typeCheck } from '#test/lib/type-check.js';

suite('options', () => {
    suite('openApi30', () => {
        test('nullable', () => {
            expectGenerated(
                { type: 'string', nullable: true, example: 'abc' },
                { Schema: 'string | null' },
                { openApi30: true }
            );
        });

        test('boolean exclusive bounds', () => {
            expectGenerated(
                { type: 'number', minimum: 1, maximum: 1, exclusiveMaximum: true },
                { Schema: 'never' },
                { openApi30: true, strict: false }
            );
        });

        test('boolean exclusive bounds that allow a value', () => {
            expectGenerated(
                { type: 'number', minimum: 1, maximum: 2, exclusiveMinimum: true },
                { Schema: 'number' },
                { openApi30: true }
            );
        });

        test('not nullable', () => {
            expectGenerated(
                { type: 'string', nullable: false },
                { Schema: 'string' },
                { openApi30: true }
            );
        });
    });

    suite('openObjects', () => {
        const openObjects = { openObjects: true };

        test('an object that allows other keys has an index signature', () => {
            expectGenerated(
                {
                    type: 'object',
                    properties: { a: { type: 'string' }, b: { type: 'number' } },
                    required: ['a'],
                },
                { Schema: '{ a: string; b?: number; [key: string]: unknown }' },
                openObjects
            );
        });

        test('an object const allows no other keys', () => {
            expectGenerated(
                { type: 'object', properties: { a: { const: { b: 1 } } } },
                { Schema: '{ a?: { b: 1 }; [key: string]: unknown }' },
                openObjects
            );
        });

        test('an object of only other keys is assignable', () => {
            // Without an index signature, TypeScript's weak type check rejects an object that shares no property with
            // a type of only optional properties
            const generated = genever(
                { type: 'object', properties: { a: { type: 'string' } } },
                openObjects
            );
            expect(
                typeCheck({
                    'generated.ts': generated,
                    'value.ts': [
                        "import type { Schema } from './generated.js';",
                        'const value = { b: 1 };',
                        'export const schema: Schema = value;',
                    ].join('\n'),
                })
            ).to.deep.equal([]);
        });

        test('additionalProperties false has no index signature', () => {
            expectGenerated(
                {
                    type: 'object',
                    properties: { a: { type: 'string' } },
                    additionalProperties: false,
                },
                { Schema: '{ a?: string }' },
                openObjects
            );
        });

        test('no properties is any object', () => {
            expectGenerated({ type: 'object' }, { Schema: 'Record<string, unknown>' }, openObjects);
        });

        test('a prefix pattern keeps its index signature', () => {
            expectGenerated(
                { type: 'object', patternProperties: { '^x-': { type: 'string' } } },
                { Schema: 'Record<string, unknown> & Record<`x-${string}`, string>' },
                openObjects
            );
        });

        test('an object of only keys that dependents do not name is assignable', () => {
            const generated = genever(
                { type: 'object', dependentRequired: { b: ['a'], c: ['a'] } },
                openObjects
            );
            expect(
                typeCheck({
                    'generated.ts': generated,
                    'value.ts': [
                        "import type { Schema } from './generated.js';",
                        'const value = { d: 1 };',
                        'export const schema: Schema = value;',
                    ].join('\n'),
                })
            ).to.deep.equal([]);
        });

        test('any pattern gives way to the index signature of other keys', () => {
            expectGenerated(
                { type: 'object', patternProperties: { '^[a-z]+$': { type: 'string' } } },
                { Schema: 'Record<string, unknown>' },
                openObjects
            );
        });

        test('propertyNames names the other keys', () => {
            expectGenerated(
                { type: 'object', properties: { a: true }, propertyNames: { pattern: '^a' } },
                { Schema: '{ a?: unknown; [key: `a${string}`]: unknown }' },
                openObjects
            );
        });

        test('dependentSchemas', () => {
            expectGenerated(
                {
                    type: 'object',
                    properties: { a: { type: 'string' }, b: { type: 'number' } },
                    dependentSchemas: { a: { required: ['b'] } },
                },
                {
                    Schema: '{ a?: string; b?: number; [key: string]: unknown } & ({ a?: never } | { b: number; [key: string]: unknown })',
                },
                openObjects
            );
        });

        test('a closed member closes the intersection', () => {
            expectGenerated(
                {
                    allOf: [
                        { type: 'object', properties: { a: { type: 'string' } } },
                        {
                            type: 'object',
                            additionalProperties: false,
                            properties: { a: { type: 'string' }, b: { type: 'number' } },
                        },
                    ],
                },
                { Schema: '{ a?: string; b?: number }' },
                openObjects
            );
        });

        test('a reference loses its index signature beside a closed member', () => {
            expectGenerated(
                {
                    $defs: { A: { type: 'object', properties: { a: { type: 'string' } } } },
                    allOf: [
                        { $ref: '#/$defs/A' },
                        {
                            type: 'object',
                            additionalProperties: false,
                            properties: { a: { type: 'string' } },
                        },
                    ],
                },
                { Schema: '{ a?: string }', A: '{ a?: string; [key: string]: unknown }' },
                openObjects
            );
        });

        test('unevaluatedProperties false has no index signature', () => {
            expectGenerated(
                {
                    $defs: { C: { type: 'object', properties: { c: { type: 'boolean' } } } },
                    type: 'object',
                    allOf: [{ properties: { a: { type: 'string' } } }, { $ref: '#/$defs/C' }],
                    properties: { b: { type: 'number' } },
                    unevaluatedProperties: false,
                },
                {
                    // Written out, without the index signature of `C`
                    Schema: '{ a?: string; b?: number; c?: boolean }',
                    C: '{ c?: boolean; [key: string]: unknown }',
                },
                openObjects
            );
        });

        test('unevaluatedProperties false without properties of its own keeps those of allOf members', () => {
            expectGenerated(
                {
                    type: 'object',
                    allOf: [{ properties: { a: { type: 'string' } } }],
                    unevaluatedProperties: false,
                },
                { Schema: '{ a?: string }' },
                openObjects
            );
        });
    });

    suite('strict disabled', () => {
        test('a schema without a type accepts every type', () => {
            expectGenerated(
                { properties: { a: { type: 'string' } }, required: ['a'] },
                { Schema: '{ a: string } | string | number | boolean | null | unknown[]' },
                { strict: false }
            );
        });

        test('keywords constrain only their own type', () => {
            expectGenerated(
                { minLength: 1, items: { type: 'number' } },
                { Schema: 'string | number[] | number | boolean | null | Record<string, unknown>' },
                { strict: false }
            );
        });

        test('values not of the type are dropped', () => {
            expectGenerated(
                { type: 'string', enum: ['a', 1, null] },
                { Schema: '"a"' },
                { strict: false }
            );
        });

        suite('contradictions accept nothing', () => {
            const never: Record<string, unknown> = {
                'minLength greater than maxLength': { type: 'string', minLength: 3, maxLength: 2 },
                'minimum greater than maximum': { type: 'number', minimum: 3, maximum: 2 },
                'equal exclusive bounds': { type: 'number', exclusiveMinimum: 2, maximum: 2 },
                'no integer between bounds': { type: 'integer', minimum: 1.2, maximum: 1.8 },
                'no integer between exclusive bounds': {
                    type: 'integer',
                    exclusiveMinimum: 1,
                    exclusiveMaximum: 2,
                },
                'minItems greater than maxItems': { type: 'array', minItems: 3, maxItems: 2 },
                'minContains greater than maxContains': {
                    type: 'array',
                    contains: true,
                    minContains: 3,
                    maxContains: 2,
                },
                'contains with maxContains 0': { type: 'array', contains: true, maxContains: 0 },
                'tuple shorter than minItems': {
                    type: 'array',
                    prefixItems: [true],
                    items: false,
                    minItems: 2,
                },
                'minProperties greater than maxProperties': {
                    type: 'object',
                    minProperties: 3,
                    maxProperties: 2,
                },
                'more required properties than maxProperties': {
                    type: 'object',
                    properties: { a: true, b: true },
                    required: ['a', 'b'],
                    maxProperties: 1,
                },
                'required property that is never valid': {
                    type: 'object',
                    properties: { a: false },
                    required: ['a'],
                },
                'minProperties more than allowed': {
                    type: 'object',
                    properties: { a: true },
                    additionalProperties: false,
                    minProperties: 2,
                },
            };
            for (const [name, schema] of Object.entries(never)) {
                test(name, () => {
                    expectGenerated(schema, { Schema: 'never' }, { strict: false });
                });
            }

            test('only the contradicting type', () => {
                expectGenerated(
                    { type: ['string', 'null'], minLength: 3, maxLength: 2 },
                    { Schema: 'null' },
                    { strict: false }
                );
            });
        });

        test('maxContains without contains is ignored', () => {
            expectGenerated(
                { type: 'array', maxContains: 0 },
                { Schema: 'unknown[]' },
                { strict: false }
            );
        });

        test('maxItems truncates a tuple', () => {
            expectGenerated(
                {
                    type: 'array',
                    prefixItems: [{ type: 'string' }, { type: 'number' }],
                    items: { type: 'boolean' },
                    maxItems: 1,
                },
                { Schema: '[string?]' },
                { strict: false }
            );
        });

        test('ignores unknown keywords', () => {
            expectGenerated(
                { type: 'string', foo: 1, nullable: true },
                { Schema: 'string' },
                { strict: false }
            );
        });

        test('ignores keywords of other types', () => {
            expectGenerated(
                { type: 'string', minimum: 1 },
                { Schema: 'string' },
                { strict: false }
            );
        });

        test('ignores then without if', () => {
            expectGenerated(
                { type: 'string', then: { type: 'number' } },
                { Schema: 'string' },
                { strict: false }
            );
        });
    });
});
