/* eslint-disable no-template-curly-in-string -- expected types are TypeScript source, with template literal types */
import { assert, expect } from '@leyman/expect';
import { genever, GeneverStrictModeError } from 'genever';
import { suite, test } from 'mocha-chain';
import { expectGenerated } from '#test/lib/expect-generated.js';
import { typeCheck } from '#test/lib/type-check.js';

const a = { a: { type: 'string' } } as const;
const kind = { kind: { type: 'string' } } as const;
const openObjects = { openObjects: true } as const;

/**
 * Expect a strict mode error, of one mistake or, in a schema that has others because of it, several.
 *
 * @param schema - schema genever rejects
 * @param pointer - pointer the error has
 * @param message - message of the first, without the pointer
 */
const expectStrictError = (schema: unknown, pointer: string, message: string): void => {
    // eslint-disable-next-line @typescript-eslint/no-confusing-void-expression -- Chai's `assert.throws` returns the error it caught, though its type says `void`
    const error = assert.throws(() => genever(schema)) as unknown;
    expect(error).to.be.instanceOf(GeneverStrictModeError);
    expect((error as GeneverStrictModeError).violations[0]).to.deep.equal({ message, pointer });
};

suite('edges', () => {
    suite('const of the schema type', () => {
        test('null', () => {
            expectGenerated({ type: 'null', const: null }, { Schema: 'null' });
        });

        test('an array', () => {
            expectGenerated({ type: 'array', const: [1] }, { Schema: '[1]' });
        });

        test('an integer', () => {
            expectGenerated({ type: 'integer', const: 1 }, { Schema: '1' });
        });

        test('a fraction', () => {
            expectGenerated({ type: 'number', const: 1.5 }, { Schema: '1.5' });
        });

        test('not a string for a number', () => {
            expectStrictError(
                { type: 'number', const: 'a' },
                '#',
                '"a" is never valid, as it is not of the schema\'s type'
            );
        });
    });

    suite('number bounds', () => {
        const empty = 'The minimum and maximum allow no number, so no value is valid';

        test('the tighter of minimum and exclusiveMinimum', () => {
            expectStrictError(
                { type: 'number', minimum: 0, exclusiveMinimum: 5, maximum: 3 },
                '#',
                empty
            );
            expectStrictError(
                { type: 'number', minimum: 5, exclusiveMinimum: 0, maximum: 4 },
                '#',
                empty
            );
            expectGenerated(
                { type: 'number', minimum: 5, exclusiveMinimum: 0, maximum: 5 },
                { Schema: 'number' }
            );
        });

        test('an exclusive bound equal to an inclusive one excludes it', () => {
            expectStrictError(
                { type: 'number', minimum: 5, exclusiveMinimum: 5, maximum: 5 },
                '#',
                empty
            );
        });

        test('the tighter of maximum and exclusiveMaximum', () => {
            expectStrictError(
                { type: 'number', minimum: 3, maximum: 10, exclusiveMaximum: 2 },
                '#',
                empty
            );
        });
    });

    suite('the edges of contradictions', () => {
        test('required properties up to maxProperties', () => {
            expectGenerated(
                { type: 'object', properties: a, required: ['a'], maxProperties: 1 },
                { Schema: '{ a: string }' }
            );
        });

        test('minProperties beyond the properties of an open object', () => {
            expectGenerated(
                { type: 'object', properties: a, minProperties: 2 },
                { Schema: '{ a?: string }' }
            );
        });

        test('minProperties of a closed object with patternProperties', () => {
            expectGenerated(
                {
                    type: 'object',
                    additionalProperties: false,
                    patternProperties: { '^x': { type: 'number' } },
                    minProperties: 1,
                },
                { Schema: '{ [key: `x${string}`]: number }' }
            );
        });

        test('minProperties of an object unevaluatedProperties closes, counting allOf members', () => {
            expectGenerated(
                {
                    type: 'object',
                    allOf: [{ properties: { a: { type: 'string' }, b: { type: 'number' } } }],
                    unevaluatedProperties: false,
                    minProperties: 2,
                },
                { Schema: '{ a?: string; b?: number }' }
            );
        });

        test('minProperties of an object unevaluatedProperties closes, counting a $ref', () => {
            expectGenerated(
                {
                    $defs: { A: { type: 'object', properties: { a: { type: 'string' } } } },
                    type: 'object',
                    $ref: '#/$defs/A',
                    unevaluatedProperties: false,
                    minProperties: 1,
                },
                { Schema: 'A', A: '{ a?: string }' }
            );
        });

        test('maxContains with the default minContains', () => {
            expectGenerated(
                { type: 'array', contains: {}, maxContains: 1 },
                { Schema: 'unknown[]' }
            );
        });

        test('maxItems beyond the prefixItems', () => {
            expectGenerated(
                { type: 'array', prefixItems: [{ type: 'string' }], maxItems: 3 },
                { Schema: '[string?, ...unknown[]]' }
            );
        });

        test('maxItems of the prefixItems leaves no other items', () => {
            expectGenerated(
                {
                    type: 'array',
                    prefixItems: [{ type: 'string' }],
                    items: { type: 'number' },
                    maxItems: 1,
                },
                { Schema: '[string?]' }
            );
        });

        test('maxItems 0 is an empty tuple', () => {
            expectGenerated(
                { type: 'array', items: { type: 'number' }, maxItems: 0 },
                { Schema: '[]' }
            );
        });
    });

    suite('strict mode keywords', () => {
        test('a type keyword in a member of a schema with no type', () => {
            expectStrictError(
                { allOf: [{ minLength: 1 }] },
                '#/allOf/0/minLength',
                '"minLength" only applies to type "string", but the schema has no type'
            );
        });

        test('only id is known beside draft-04 keywords', () => {
            expectStrictError(
                // eslint-disable-next-line unicorn/prefer-https -- draft-04's own $schema is http
                { $schema: 'http://json-schema.org/draft-04/schema#', type: 'string', foo: 1 },
                '#/foo',
                'Unknown keyword "foo"'
            );
        });

        test('an OpenAPI keyword outside OpenAPI', () => {
            expectStrictError({ type: 'string', xml: {} }, '#/xml', 'Unknown keyword "xml"');
        });
    });

    suite('not', () => {
        test('of only annotations excludes everything', () => {
            expectGenerated(
                { type: ['string', 'null'], not: { description: 'anything' } },
                { Schema: 'never' }
            );
        });

        test('of integer leaves number', () => {
            expectGenerated({ type: 'number', not: { type: 'integer' } }, { Schema: 'number' });
        });

        test('excludes null, but not integers, from numbers', () => {
            expectGenerated(
                { type: ['number', 'null'], not: { type: ['null', 'integer'] } },
                { Schema: 'number | null' }
            );
        });

        test('excludes no literal a keyword of it might keep', () => {
            expectGenerated(
                {
                    type: ['string', 'integer'],
                    enum: ['a', 1, 2],
                    not: { type: ['string', 'integer'], enum: ['a', 1], minLength: 2 },
                },
                { Schema: '"a" | 1 | 2' }
            );
        });

        test('excludes no literal through an anyOf', () => {
            expectGenerated(
                {
                    type: 'string',
                    enum: ['a', 'b', 'cc'],
                    not: { anyOf: [{ type: 'string', enum: ['a', 'cc'], minLength: 2 }] },
                },
                { Schema: '"a" | "b" | "cc"' }
            );
        });

        test('excludes no literal through a nested not', () => {
            expectGenerated(
                {
                    type: 'string',
                    enum: ['a', 'b', 'c'],
                    not: {
                        type: 'string',
                        enum: ['a', 'b'],
                        not: { type: 'string', pattern: '^a' },
                    },
                },
                { Schema: '"a" | "b" | "c"' }
            );
        });

        test('excludes no literal through a $ref', () => {
            expectGenerated(
                {
                    type: 'string',
                    enum: ['a', 'b', 'c'],
                    not: { $ref: '#/$defs/B' },
                    $defs: {
                        B: {
                            type: 'string',
                            enum: ['a', 'b'],
                            minLength: 2,
                            anyOf: [true, { $ref: '#' }],
                        },
                    },
                },
                { Schema: '"a" | "b" | "c"', B: '"a" | "b"' },
                { strict: false }
            );
        });
    });

    suite('propertyNames', () => {
        test('that only bounds length keeps string keys', () => {
            expectGenerated(
                { type: 'object', propertyNames: { maxLength: 3 } },
                { Schema: 'Record<string, unknown>' }
            );
        });

        test('only names string literals', () => {
            expectGenerated(
                {
                    type: 'object',
                    additionalProperties: { type: 'number' },
                    propertyNames: { enum: ['a', 1] },
                },
                { Schema: '{ a?: number }' },
                { strict: false }
            );
        });

        test('names the additional properties beside declared ones', () => {
            expectGenerated(
                {
                    type: 'object',
                    properties: { a: { type: 'string' }, b: { type: 'string' } },
                    additionalProperties: { type: 'number' },
                    propertyNames: { enum: ['a', 'b', 'c'] },
                },
                { Schema: '{ a?: string; b?: string; c?: number }' }
            );
        });

        test('of a pattern, with openObjects, declares no keys', () => {
            expectGenerated(
                { type: 'object', propertyNames: { pattern: '^x' } },
                { Schema: 'Record<string, unknown>' },
                openObjects
            );
        });
    });

    suite('unevaluatedProperties false', () => {
        test('beside additionalProperties false', () => {
            expectGenerated(
                {
                    type: 'object',
                    additionalProperties: false,
                    unevaluatedProperties: false,
                    allOf: [{ properties: a }],
                },
                { Schema: 'Record<string, never>' }
            );
        });

        for (const keyword of ['anyOf', 'oneOf']) {
            test(`leaves open what ${keyword} may evaluate`, () => {
                expectGenerated(
                    {
                        type: 'object',
                        properties: a,
                        unevaluatedProperties: false,
                        [keyword]: [{ properties: { b: { type: 'string' } } }],
                    },
                    { Schema: '{ a?: string; b?: string; [key: string]: unknown }' },
                    openObjects
                );
            });
        }

        test('leaves open what dependencies may evaluate', () => {
            expectGenerated(
                {
                    type: 'object',
                    properties: a,
                    unevaluatedProperties: false,
                    dependencies: { a: ['a'], b: { required: ['a'] } },
                },
                {
                    Schema: '{ a?: string; [key: string]: unknown } & ({ a?: never } | { a: string }) & ({ b?: never } | { a: string; [key: string]: unknown })',
                },
                openObjects
            );
        });

        test('closes patternProperties', () => {
            expectGenerated(
                {
                    type: 'object',
                    patternProperties: { '^x': { type: 'number' } },
                    unevaluatedProperties: false,
                },
                { Schema: '{ [key: `x${string}`]: number }' },
                openObjects
            );
        });

        test('closes beside an allOf of true', () => {
            expectGenerated(
                { type: 'object', properties: a, unevaluatedProperties: false, allOf: [true] },
                { Schema: '{ a?: string }' },
                openObjects
            );
        });

        test('closes the properties of allOf', () => {
            expectGenerated(
                { type: 'object', unevaluatedProperties: false, allOf: [{ properties: a }] },
                { Schema: '{ a?: string }' },
                openObjects
            );
        });

        test('rejects an allOf member that is not a schema', () => {
            // eslint-disable-next-line @typescript-eslint/no-confusing-void-expression -- Chai's `assert.throws` returns the error it caught, though its type says `void`
            const error = assert.throws(() =>
                genever({
                    type: 'object',
                    properties: a,
                    unevaluatedProperties: false,
                    allOf: [null],
                })
            ) as unknown;
            expect(error).to.include({
                name: 'GeneverInvalidSchemaError',
                pointer: '#/allOf/0',
                message: 'Must be an object (at #/allOf/0)',
            });
        });

        test('closes the properties of a $ref', () => {
            expectGenerated(
                {
                    type: 'object',
                    unevaluatedProperties: false,
                    $ref: '#/$defs/A',
                    $defs: { A: { type: 'object', properties: a } },
                },
                { Schema: '{ a?: string }', A: '{ a?: string }' }
            );
        });

        test('a pattern of some keys leaves those of a $ref as they are', () => {
            expectGenerated(
                {
                    type: 'object',
                    unevaluatedProperties: false,
                    patternProperties: { '^[a-z]{2}$': { type: 'number' } },
                    $ref: '#/$defs/A',
                    $defs: { A: { type: 'object', properties: a } },
                },
                { Schema: '{ a?: string; [key: string]: unknown }', A: '{ a?: string }' }
            );
        });

        test('leaves a $ref with patternProperties as it is', () => {
            expectGenerated(
                {
                    type: 'object',
                    unevaluatedProperties: false,
                    $ref: '#/$defs/A',
                    $defs: {
                        A: {
                            type: 'object',
                            properties: a,
                            patternProperties: { '^x': { type: 'number' } },
                        },
                    },
                },
                {
                    Schema: 'Record<string, unknown> & A',
                    A: '{ a?: string; [key: `x${string}`]: number }',
                }
            );
        });

        test('resolves a $ref in allOf against its member’s $id', () => {
            expectGenerated(
                {
                    $id: 'https://x.test/root',
                    type: 'object',
                    unevaluatedProperties: false,
                    allOf: [{ $id: 'https://x.test/sub/m', $ref: 'other' }],
                    $defs: {
                        Other: { $id: 'https://x.test/other', type: 'object', anyOf: [true] },
                        SubOther: {
                            $id: 'https://x.test/sub/other',
                            type: 'object',
                            properties: { b: { type: 'string' } },
                        },
                    },
                },
                {
                    Schema: '{ b?: string }',
                    Other: 'Record<string, unknown>',
                    SubOther: '{ b?: string }',
                }
            );
        });
    });

    suite('a discriminator property must be required', () => {
        const unrequired =
            'discriminator property "kind" must be required, by the schema or by every oneOf or anyOf branch';
        const discriminated = {
            type: 'object',
            properties: kind,
            discriminator: { propertyName: 'kind' },
        } as const;

        test('by every anyOf branch', () => {
            expectGenerated(
                { ...discriminated, anyOf: [{ required: ['kind'] }, { required: ['kind'] }] },
                { Schema: '{ kind: string }' }
            );
        });

        test('not only some oneOf branches', () => {
            expectStrictError(
                { ...discriminated, oneOf: [true, { required: ['kind'] }] },
                '#/discriminator',
                unrequired
            );
        });

        test('not by a referenced schema that does not require it', () => {
            expectStrictError(
                {
                    ...discriminated,
                    oneOf: [{ $ref: '#/$defs/A' }],
                    $defs: { A: { type: 'object' } },
                },
                '#/discriminator',
                unrequired
            );
        });

        test('by any allOf member', () => {
            expectGenerated(
                { ...discriminated, allOf: [{ type: 'object' }, { required: ['kind'] }] },
                { Schema: '{ kind: string }' }
            );
        });

        test('not by a reference back to itself', () => {
            expectStrictError(
                { ...discriminated, allOf: [{ $ref: '#' }] },
                '#/discriminator',
                unrequired
            );
        });

        test('by an allOf member’s $ref, against the member’s $id', () => {
            expectGenerated(
                {
                    $id: 'https://x.test/root',
                    ...discriminated,
                    allOf: [{ $id: 'https://x.test/sub/m', $ref: 'other' }],
                    $defs: {
                        Other: { $id: 'https://x.test/other', type: 'object' },
                        SubOther: {
                            $id: 'https://x.test/sub/other',
                            type: 'object',
                            properties: kind,
                            required: ['kind'],
                        },
                    },
                },
                {
                    Schema: '{ kind?: string } & SubOther',
                    Other: 'Record<string, unknown>',
                    SubOther: '{ kind: string }',
                }
            );
        });

        test('with a mapping only to schema names', () => {
            expectStrictError(
                {
                    ...discriminated,
                    required: ['kind'],
                    discriminator: { propertyName: 'kind', mapping: { x: 1 } },
                },
                '#/discriminator/mapping/x',
                'discriminator mapping "x" refers to a schema that does not exist'
            );
        });
    });

    suite('references', () => {
        const cycle = {
            $defs: {
                A: { anyOf: [{ type: 'string' }, { $ref: '#/$defs/B' }] },
                B: { $ref: '#/$defs/C' },
                C: { anyOf: [{ type: 'number' }, { $ref: '#/$defs/A' }] },
            },
        };

        test('a cycle through a reference of only a reference never matches', () => {
            expectStrictError(
                cycle,
                '#/$defs/C/anyOf/1/$ref',
                '$ref "#/$defs/A" refers back to a schema it is part of, without a property or item in between, so it never matches'
            );
        });

        test('a cycle through a reference of only a reference, outside strict mode', () => {
            expectGenerated(
                cycle,
                {
                    Schema: 'unknown',
                    A: 'string | number',
                    B: 'string | number',
                    C: 'string | number',
                },
                { strict: false }
            );
        });

        test('a group of only annotations and definitions is not generated', () => {
            const source = genever({
                $defs: {
                    Group: {
                        $comment: 'c',
                        description: 'd',
                        definitions: { A: { type: 'string' } },
                    },
                },
                $ref: '#/$defs/Group/definitions/A',
            });

            expect(source).not.to.contain('Group');
            expect(typeCheck({ 'generated.ts': source })).to.deep.equal([]);
        });
    });
});
