/* eslint-disable no-template-curly-in-string -- expected types are TypeScript source, with template literal types */
import { suite, test } from 'mocha-chain';
import { expectGenerated } from '#test/lib/expect-generated.js';

/**
 * An object with one required string property.
 *
 * @param key - name of the property
 * @returns schema
 */
const objectOf = (key: string): unknown => ({
    type: 'object',
    properties: { [key]: { type: 'string' } },
    required: [key],
});

/**
 * `{ a: string; bN: string }` for each N given.
 *
 * @param numbers - suffixes of the `b` properties
 * @returns union of the objects, as TypeScript source
 */
const distributed = (numbers: readonly number[]): string =>
    numbers.map(i => `{ a: string; b${i}: string }`).join(' | ');

suite('simplification', () => {
    suite('not', () => {
        test('excluding a literal leaves its primitive', () => {
            expectGenerated({ type: 'string', not: { const: 'a' } }, { Schema: 'string' });
        });

        test('excludes a literal from a nested union', () => {
            expectGenerated(
                { anyOf: [{ enum: ['a', 'b'] }, { type: 'null' }], not: { const: 'a' } },
                { Schema: '"b" | null' }
            );
        });
    });

    suite('intersections', () => {
        test('a reference is kept beside its primitive', () => {
            expectGenerated(
                {
                    allOf: [{ $ref: '#/$defs/A' }, { type: 'string' }],
                    $defs: { A: { type: 'string', minLength: 1 } },
                },
                { Schema: 'A & string', A: 'string' }
            );
        });

        test('an object and a template are never', () => {
            expectGenerated(
                { allOf: [objectOf('a'), { type: 'string', pattern: '^a' }] },
                { Schema: 'never' }
            );
        });

        test('nested intersections are flattened', () => {
            expectGenerated(
                {
                    allOf: [
                        {
                            allOf: [
                                { type: 'string', pattern: '^a' },
                                { type: 'string', pattern: 'b$' },
                            ],
                        },
                        objectOf('a'),
                    ],
                },
                { Schema: 'never' }
            );
        });

        test('an object with a union of objects of several classes', () => {
            expectGenerated(
                {
                    type: 'object',
                    anyOf: [
                        objectOf('a'),
                        { properties: { b: { type: 'number' } } },
                        objectOf('c'),
                    ],
                },
                {
                    Schema: 'Record<string, unknown> & ({ a: string } | { b?: number } | { c: string })',
                }
            );
        });

        test('tuples that differ are each kept', () => {
            expectGenerated(
                {
                    type: 'array',
                    allOf: [
                        { prefixItems: [{ type: 'string' }], minItems: 1 },
                        { prefixItems: [{}, { type: 'string' }], minItems: 2 },
                        { items: { type: 'string', minLength: 1 } },
                    ],
                },
                {
                    Schema: '[string, ...unknown[]] & [unknown, string, ...unknown[]] & string[]',
                }
            );
        });

        test('arrays merge beside a reference', () => {
            expectGenerated(
                {
                    allOf: [
                        { $ref: '#/$defs/A' },
                        { type: 'array', items: { type: 'string' } },
                        { type: 'array', minItems: 1 },
                    ],
                    $defs: { A: { type: 'array' } },
                },
                { Schema: 'A & [string, ...string[]]', A: 'unknown[]' }
            );
        });
    });

    suite('closed objects', () => {
        test('close an object merged from nested allOf', () => {
            expectGenerated(
                {
                    type: 'object',
                    additionalProperties: { type: 'number' },
                    allOf: [
                        {
                            allOf: [
                                { properties: { a: {} } },
                                { properties: { a: {} }, additionalProperties: false },
                            ],
                        },
                    ],
                },
                { Schema: '{ a?: unknown }' }
            );
        });

        test('object values of enum are closed', () => {
            expectGenerated(
                {
                    type: 'object',
                    additionalProperties: { type: 'number' },
                    enum: [{ a: 1 }, { b: 2 }],
                },
                { Schema: '{ a: 1 } | { b: 2 }' }
            );
        });

        test('a union of closed objects keeps each one’s keys', () => {
            expectGenerated(
                {
                    type: 'object',
                    patternProperties: { '^x': { const: 1 } },
                    anyOf: [
                        {
                            additionalProperties: false,
                            patternProperties: { '^x': { type: 'number' } },
                        },
                        {
                            additionalProperties: false,
                            properties: { a: {} },
                            patternProperties: { '^x': { type: 'number' } },
                        },
                    ],
                },
                {
                    Schema: 'Record<`x${string}`, 1> & (Record<`x${string}`, number> | ({ a?: unknown } & Record<`x${string}`, number>))',
                }
            );
        });

        test('an intersection in a union beside a closed object', () => {
            expectGenerated(
                {
                    type: 'object',
                    additionalProperties: false,
                    properties: { a: {} },
                    anyOf: [
                        { $ref: '#/$defs/A', patternProperties: { '^x': { type: 'string' } } },
                        { required: ['a'] },
                    ],
                    $defs: { A: { type: 'object' } },
                },
                { Schema: '{ a?: unknown } & (A | { a: unknown })', A: 'Record<string, unknown>' }
            );
        });
    });

    suite('distributing an intersection over unions', () => {
        const consts = (count: number): unknown[] =>
            Array.from({ length: count }, (_, i) => ({ const: `s${i + 1}` }));
        const objects = (count: number): unknown[] =>
            Array.from({ length: count }, (_, i) => objectOf(`b${i + 1}`));

        test('stops past 32 combinations', () => {
            expectGenerated(
                { allOf: [{ anyOf: [objectOf('a'), ...consts(5)] }, { anyOf: objects(6) }] },
                {
                    Schema: '({ a: string } | "s1" | "s2" | "s3" | "s4" | "s5") & ({ b1: string } | { b2: string } | { b3: string } | { b4: string } | { b5: string } | { b6: string })',
                }
            );
        });

        test('happens at 32 combinations', () => {
            expectGenerated(
                { allOf: [{ anyOf: [objectOf('a'), ...consts(3)] }, { anyOf: objects(8) }] },
                { Schema: distributed([1, 2, 3, 4, 5, 6, 7, 8]) }
            );
        });

        test('counts the members that fall away', () => {
            expectGenerated(
                {
                    allOf: [
                        objectOf('a'),
                        {
                            anyOf: [
                                ...Array.from({ length: 32 }, (_, i) => objectOf(`b${i}`)),
                                { type: 'string' },
                            ],
                        },
                    ],
                },
                { Schema: distributed(Array.from({ length: 32 }, (_, i) => i)) }
            );
        });
    });
});
