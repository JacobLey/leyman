/* eslint-disable no-template-curly-in-string -- expected types are TypeScript source, with template literal types */
import { suite, test } from 'mocha-chain';
import { expectGenerated } from '#test/lib/expect-generated.js';

suite('composition', () => {
    suite('allOf', () => {
        test('intersects objects', () => {
            expectGenerated(
                {
                    allOf: [
                        { type: 'object', properties: { a: { type: 'string' } }, required: ['a'] },
                        { type: 'object', properties: { b: { type: 'number' } } },
                    ],
                },
                { Schema: '{ a: string; b?: number }' }
            );
        });

        test('intersects the same property', () => {
            expectGenerated(
                {
                    allOf: [
                        { type: 'object', properties: { a: { type: ['string', 'null'] } } },
                        {
                            type: 'object',
                            properties: { a: { type: 'string' } },
                            required: ['a'],
                        },
                    ],
                },
                { Schema: '{ a: string }' }
            );
        });

        suite('a closed member closes the intersection', () => {
            test('of objects', () => {
                expectGenerated(
                    {
                        allOf: [
                            {
                                type: 'object',
                                additionalProperties: true,
                                properties: { a: { type: 'string' } },
                            },
                            {
                                type: 'object',
                                additionalProperties: false,
                                properties: { a: { type: 'string' }, b: { type: 'number' } },
                            },
                        ],
                    },
                    { Schema: '{ a?: string; b?: number }' }
                );
            });

            test('keeping index signatures of the keys it allows', () => {
                expectGenerated(
                    {
                        allOf: [
                            {
                                type: 'object',
                                patternProperties: { '^x-': { type: 'string' }, '^y-': true },
                            },
                            {
                                type: 'object',
                                additionalProperties: false,
                                patternProperties: { '^x-': true },
                            },
                        ],
                    },
                    { Schema: '{ [key: `x-${string}`]: string }' }
                );
            });

            test('of the branches of anyOf', () => {
                expectGenerated(
                    {
                        type: 'object',
                        additionalProperties: false,
                        properties: { a: { type: 'string' }, b: { type: 'number' } },
                        anyOf: [
                            { required: ['a'], additionalProperties: true },
                            { required: ['b'] },
                        ],
                    },
                    {
                        Schema: '{ a?: string; b?: number } & ({ a: string } | { b: number })',
                    }
                );
            });

            test('of a branch beside a reference', () => {
                expectGenerated(
                    {
                        $defs: { B: { type: 'object' } },
                        type: 'object',
                        additionalProperties: false,
                        properties: { a: { type: 'string' } },
                        anyOf: [{ $ref: '#/$defs/B', required: ['a'] }, { required: ['a'] }],
                    },
                    {
                        Schema: '{ a?: string } & ({ a: string } & B | { a: string })',
                        B: 'Record<string, unknown>',
                    }
                );
            });

            test('by an object enum', () => {
                expectGenerated(
                    {
                        type: 'object',
                        properties: { a: { type: 'string' } },
                        enum: [{ a: 'x' }, { a: 'y' }],
                    },
                    { Schema: '{ a?: string } & ({ a: "x" } | { a: "y" })' }
                );
            });

            test('by an object enum, of the keys none of its objects has', () => {
                expectGenerated(
                    {
                        type: 'object',
                        properties: { a: { type: 'string' }, c: {} },
                        enum: [{ a: 'x' }, { a: 'y' }],
                    },
                    { Schema: '{ a?: string } & ({ a: "x" } | { a: "y" })' }
                );
            });

            test('by a const object', () => {
                expectGenerated(
                    { type: 'object', properties: { a: { type: 'string' } }, const: { a: 'x' } },
                    { Schema: '{ a: "x" }' }
                );
            });

            suite('to its own keys, as additionalProperties reads only the properties beside it', () => {
                const closedMember = {
                    type: 'object',
                    properties: { a: { type: 'string' } },
                    additionalProperties: false,
                };

                test('leaving out the properties of other members', () => {
                    expectGenerated(
                        { allOf: [closedMember, { type: 'object', properties: { b: {} } }] },
                        { Schema: '{ a?: string }' }
                    );
                });

                test('by the schema beside its members', () => {
                    expectGenerated(
                        {
                            ...closedMember,
                            allOf: [{ properties: { a: { type: 'string', minLength: 1 }, b: {} } }],
                        },
                        { Schema: '{ a?: string }' }
                    );
                });

                test('by the index signatures it has', () => {
                    expectGenerated(
                        {
                            allOf: [
                                {
                                    type: 'object',
                                    patternProperties: { '^x-': { type: 'string' } },
                                    additionalProperties: false,
                                },
                                { type: 'object', properties: { 'x-a': {}, b: {} } },
                            ],
                        },
                        { Schema: '{ "x-a"?: unknown } & { [key: `x-${string}`]: string }' }
                    );
                });

                test('not by an index signature of never', () => {
                    expectGenerated(
                        {
                            allOf: [
                                {
                                    type: 'object',
                                    patternProperties: { '^x-': false },
                                    additionalProperties: false,
                                },
                                { type: 'object', properties: { 'x-a': {} } },
                            ],
                        },
                        { Schema: '{ [key: `x-${string}`]: never }' },
                        { strict: false }
                    );
                });

                test('leaving out a branch that requires another key', () => {
                    expectGenerated(
                        {
                            ...closedMember,
                            properties: { a: { type: 'string' }, b: { type: 'number' } },
                            anyOf: [{ required: ['c'] }, { required: ['b'] }],
                        },
                        { Schema: '{ a?: string; b: number }' },
                        { strict: false }
                    );
                });

                test('as a member closed to the same keys does', () => {
                    expectGenerated(
                        {
                            allOf: [
                                closedMember,
                                {
                                    type: 'object',
                                    properties: { b: {} },
                                    additionalProperties: false,
                                },
                            ],
                        },
                        { Schema: 'Record<string, never>' }
                    );
                });

                test('so a member that requires another key leaves no value, without strict mode', () => {
                    expectGenerated(
                        {
                            allOf: [
                                closedMember,
                                { type: 'object', properties: { b: {} }, required: ['b'] },
                            ],
                        },
                        { Schema: 'never' },
                        { strict: false }
                    );
                });

                test('but not one closed to the keys of the other members', () => {
                    expectGenerated(
                        {
                            type: 'object',
                            properties: { a: { type: 'string' } },
                            allOf: [{ properties: { b: { type: 'number' } } }],
                            unevaluatedProperties: false,
                        },
                        { Schema: '{ a?: string; b?: number }' }
                    );
                });

                test('which it is once they are merged into it', () => {
                    expectGenerated(
                        {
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
                        { Schema: '{ a?: string; b?: number }' }
                    );
                });

                test('or null', () => {
                    expectGenerated(
                        {
                            type: ['object', 'null'],
                            properties: { c: {} },
                            allOf: [
                                {
                                    type: ['object', 'null'],
                                    properties: { a: { type: 'string' } },
                                    allOf: [{ properties: { b: { type: 'number' } } }],
                                    unevaluatedProperties: false,
                                },
                            ],
                        },
                        { Schema: '{ a?: string; b?: number } | null' }
                    );
                });

                test('with its dependents', () => {
                    expectGenerated(
                        {
                            type: 'object',
                            properties: { a: { type: 'string' } },
                            allOf: [{ properties: { b: { type: 'number' } } }],
                            dependentRequired: { a: ['b'] },
                            unevaluatedProperties: false,
                        },
                        { Schema: '{ a?: string; b?: number } & ({ a?: never } | { b: unknown })' }
                    );
                });

                test('unless a reference keeps its keys beside it', () => {
                    expectGenerated(
                        {
                            $defs: { B: { type: 'object', properties: { b: { type: 'number' } } } },
                            type: 'object',
                            properties: { c: {} },
                            allOf: [
                                {
                                    properties: { a: { type: 'string' } },
                                    $ref: '#/$defs/B',
                                    unevaluatedProperties: false,
                                },
                            ],
                        },
                        { Schema: '{ c?: unknown; a?: string } & B', B: '{ b?: number }' }
                    );
                });
            });

            suite('through a reference, by writing out the type it names', () => {
                const closed = {
                    type: 'object',
                    properties: { a: { type: 'string' } },
                    additionalProperties: false,
                };

                test('to drop its index signature', () => {
                    expectGenerated(
                        {
                            $defs: {
                                A: {
                                    type: 'object',
                                    additionalProperties: true,
                                    properties: { a: { type: 'string' } },
                                },
                            },
                            allOf: [{ $ref: '#/$defs/A' }, closed],
                        },
                        {
                            Schema: '{ a?: string }',
                            A: '{ a?: string; [key: string]: unknown }',
                        }
                    );
                });

                test('when the type it names is closed', () => {
                    expectGenerated(
                        {
                            $defs: { A: closed },
                            allOf: [
                                { $ref: '#/$defs/A' },
                                { type: 'object', properties: { b: { type: 'number' } } },
                            ],
                        },
                        { Schema: '{ a?: string }', A: '{ a?: string }' }
                    );
                });

                test('through the references of the type it names', () => {
                    expectGenerated(
                        {
                            $defs: {
                                A: {
                                    allOf: [
                                        { $ref: '#/$defs/C' },
                                        { type: 'object', properties: { a: { type: 'string' } } },
                                    ],
                                },
                                C: {
                                    type: 'object',
                                    properties: { a: { type: 'string' }, c: { type: 'string' } },
                                    additionalProperties: false,
                                },
                            },
                            allOf: [
                                { $ref: '#/$defs/A' },
                                { $ref: '#/$defs/A' },
                                { type: 'object', properties: { d: { type: 'number' } } },
                            ],
                        },
                        {
                            Schema: '{ a?: string; c?: string }',
                            A: '{ a?: string } & C',
                            C: '{ a?: string; c?: string }',
                        }
                    );
                });

                test('of an intersection', () => {
                    expectGenerated(
                        {
                            $defs: {
                                A: {
                                    type: 'object',
                                    properties: { a: { type: 'string' } },
                                    dependentRequired: { a: ['b'] },
                                },
                            },
                            allOf: [{ $ref: '#/$defs/A' }, closed],
                        },
                        {
                            Schema: '{ a?: never }',
                            A: '{ a?: string } & ({ a?: never } | { b: unknown })',
                        }
                    );
                });

                test('of a union', () => {
                    expectGenerated(
                        {
                            $defs: {
                                A: closed,
                                B: {
                                    type: 'object',
                                    properties: { b: { type: 'number' } },
                                    additionalProperties: false,
                                },
                            },
                            allOf: [
                                { anyOf: [{ $ref: '#/$defs/A' }, { $ref: '#/$defs/B' }] },
                                { type: 'object', properties: { c: { type: 'number' } } },
                            ],
                        },
                        {
                            Schema: '{ a?: string } | { b?: number }',
                            A: '{ a?: string }',
                            B: '{ b?: number }',
                        }
                    );
                });

                test('of a property', () => {
                    expectGenerated(
                        {
                            $defs: { A: closed },
                            type: 'object',
                            properties: {
                                items: {
                                    type: 'array',
                                    items: {
                                        allOf: [
                                            { $ref: '#/$defs/A' },
                                            {
                                                type: 'object',
                                                properties: { b: { type: 'number' } },
                                            },
                                        ],
                                    },
                                },
                            },
                        },
                        { Schema: '{ items?: { a?: string }[] }', A: '{ a?: string }' }
                    );
                });

                test('once, though it refers to itself', () => {
                    // The copy keeps the property type the named type has, so writing out ends
                    expectGenerated(
                        {
                            type: 'object',
                            properties: {
                                a: { type: 'string' },
                                next: {
                                    allOf: [
                                        { $ref: '#' },
                                        { type: 'object', properties: { b: { type: 'number' } } },
                                    ],
                                },
                            },
                            additionalProperties: false,
                        },
                        {
                            Schema: '{ a?: string; next?: { a?: string; next?: { b?: number } & Schema } }',
                        }
                    );
                });

                test('as never, of a required property it rejects', () => {
                    expectGenerated(
                        {
                            $defs: { A: closed },
                            allOf: [
                                { $ref: '#/$defs/A' },
                                {
                                    type: 'object',
                                    properties: { b: { type: 'number' } },
                                    required: ['b'],
                                },
                            ],
                        },
                        { Schema: 'never', A: '{ a?: string }' }
                    );
                });

                test('unless closing changes no member', () => {
                    expectGenerated(
                        {
                            $defs: { A: closed },
                            allOf: [
                                { $ref: '#/$defs/A' },
                                {
                                    type: 'object',
                                    properties: { a: { type: 'string' } },
                                    required: ['a'],
                                },
                            ],
                        },
                        { Schema: '{ a: string } & A', A: '{ a?: string }' }
                    );
                });

                test('unless no member is closed', () => {
                    expectGenerated(
                        {
                            $defs: { A: { type: 'object', properties: { a: { type: 'string' } } } },
                            allOf: [
                                { $ref: '#/$defs/A' },
                                { type: 'object', properties: { b: { type: 'number' } } },
                            ],
                        },
                        { Schema: '{ b?: number } & A', A: '{ a?: string }' }
                    );
                });
            });
        });

        test('inherits the parent type', () => {
            expectGenerated(
                { type: ['string', 'null'], allOf: [{ pattern: '^a' }, { pattern: 'b$' }] },
                { Schema: '(`a${string}` & `${string}b`) | null' }
            );
        });

        test('conflicting types are never', () => {
            expectGenerated(
                { allOf: [{ type: 'string' }, { type: 'number' }] },
                { Schema: 'never' }
            );
        });

        test('conflicting values are never', () => {
            expectGenerated({ allOf: [{ const: 'a' }, { const: 'b' }] }, { Schema: 'never' });
        });

        test('narrows arrays', () => {
            expectGenerated(
                { type: 'array', allOf: [{ items: { type: 'string' } }, { minItems: 1 }] },
                { Schema: '[string, ...string[]]' }
            );
        });

        test('narrows the items of arrays', () => {
            expectGenerated(
                {
                    allOf: [
                        { type: 'array', items: { type: ['string', 'number'] } },
                        { type: 'array', items: { type: 'string' } },
                    ],
                },
                { Schema: 'string[]' }
            );
        });

        test('narrows the items of a tuple', () => {
            expectGenerated(
                {
                    type: 'array',
                    allOf: [
                        { prefixItems: [true], items: false, minItems: 1 },
                        { items: { type: 'number' } },
                    ],
                },
                { Schema: '[number]' }
            );
        });

        test('two tuples stay an intersection', () => {
            expectGenerated(
                {
                    type: 'array',
                    allOf: [
                        { prefixItems: [{ type: 'string' }], minItems: 1 },
                        { prefixItems: [true, { type: 'number' }], minItems: 2 },
                    ],
                },
                { Schema: '[string, ...unknown[]] & [unknown, number, ...unknown[]]' }
            );
        });

        test('many unions are not distributed', () => {
            const values = ['a', 'b', 'c', 'd', 'e', 'f'];
            expectGenerated(
                { allOf: [{ enum: values }, { enum: values.map(value => value.toUpperCase()) }] },
                {
                    Schema: '("a" | "b" | "c" | "d" | "e" | "f") & ("A" | "B" | "C" | "D" | "E" | "F")',
                }
            );
        });
    });

    suite('anyOf and oneOf', () => {
        test('anyOf is a union', () => {
            expectGenerated(
                { anyOf: [{ type: 'string' }, { type: 'number' }] },
                { Schema: 'string | number' }
            );
        });

        test('oneOf is a union', () => {
            expectGenerated(
                {
                    oneOf: [
                        {
                            type: 'object',
                            properties: { kind: { const: 'a' } },
                            required: ['kind'],
                        },
                        {
                            type: 'object',
                            properties: { kind: { const: 'b' } },
                            required: ['kind'],
                        },
                    ],
                },
                { Schema: '{ kind: "a" } | { kind: "b" }' }
            );
        });

        test('a discriminator is allowed, and does not change the union', () => {
            expectGenerated(
                {
                    oneOf: [
                        {
                            type: 'object',
                            properties: { kind: { const: 'a' } },
                            required: ['kind'],
                        },
                        {
                            type: 'object',
                            properties: { kind: { const: 'b' } },
                            required: ['kind'],
                        },
                    ],
                    discriminator: { propertyName: 'kind' },
                },
                { Schema: '{ kind: "a" } | { kind: "b" }' }
            );
        });

        test('type object is redundant next to a oneOf of objects', () => {
            expectGenerated(
                {
                    type: 'object',
                    oneOf: [
                        { properties: { kind: { const: 'a' } }, required: ['kind'] },
                        { properties: { kind: { const: 'b' } }, required: ['kind'] },
                    ],
                },
                { Schema: '{ kind: "a" } | { kind: "b" }' }
            );
        });

        test('literals are absorbed by their type', () => {
            expectGenerated(
                { anyOf: [{ type: 'string' }, { const: 'a' }, { pattern: '^a', type: 'string' }] },
                { Schema: 'string' }
            );
        });

        test('nested unions are flattened', () => {
            expectGenerated(
                { anyOf: [{ type: ['string', 'null'] }, { type: 'number' }] },
                { Schema: 'string | null | number' }
            );
        });

        test('unknown absorbs everything', () => {
            expectGenerated({ anyOf: [{ type: 'string' }, true] }, { Schema: 'unknown' });
        });

        test('narrowed by the parent', () => {
            expectGenerated(
                { type: 'string', anyOf: [{ type: 'string', pattern: '^a' }, { type: 'number' }] },
                { Schema: '`a${string}`' }
            );
        });
    });

    suite('if then else', () => {
        test('if, then and else', () => {
            expectGenerated(
                {
                    type: 'object',
                    properties: { kind: { type: 'string' }, a: { type: 'number' } },
                    if: { properties: { kind: { const: 'a' } }, required: ['kind'] },
                    then: { required: ['a'] },
                    else: { properties: { a: false } },
                },
                {
                    Schema: '{ kind: "a"; a: number } | { kind?: string; a?: never }',
                }
            );
        });

        test('without else allows anything else', () => {
            expectGenerated(
                { type: 'string', if: { pattern: '^a' }, then: { pattern: 'b$' } },
                { Schema: 'string' }
            );
        });

        test('without then', () => {
            expectGenerated(
                { if: { type: 'string' }, else: { type: 'number' } },
                { Schema: 'string | number' }
            );
        });
    });

    suite('not', () => {
        test('not anything is never', () => {
            expectGenerated({ not: {} }, { Schema: 'never' });
        });

        test('removes null', () => {
            expectGenerated(
                { type: ['string', 'null'], not: { type: 'null' } },
                { Schema: 'string' }
            );
        });

        test('removes values', () => {
            expectGenerated(
                { enum: ['a', 'b', 'c'], not: { enum: ['a', 'b'] } },
                { Schema: '"c"' }
            );
        });

        test('removes the only value', () => {
            expectGenerated({ const: 'a', not: { const: 'a' } }, { Schema: 'never' });
        });

        test('other schemas leave the type', () => {
            expectGenerated({ type: 'string', not: { pattern: '^a' } }, { Schema: 'string' });
        });

        test('not of annotations is never', () => {
            expectGenerated(
                { not: { description: 'Anything', $comment: 'x' } },
                { Schema: 'never' }
            );
        });

        test('keywords of other types leave values', () => {
            expectGenerated(
                { enum: ['a', 1, null], not: { enum: ['a', null], minimum: 0 } },
                { Schema: '1' },
                { strict: false }
            );
        });

        test('schemas a type approximates leave the type', () => {
            for (const not of [
                // Accepts nothing, as every value matches both
                { oneOf: [{}, {}] },
                // Accept everything but strings
                { if: { type: 'string' }, then: false },
                { allOf: [{ not: { type: 'string' } }] },
                // Accepts numbers of at least 0, and everything else
                { minimum: 0 },
                { $ref: '#/$defs/anything' },
            ]) {
                expectGenerated(
                    { not, $defs: { anything: {} } },
                    { Schema: 'unknown', Anything: 'unknown' },
                    { strict: false }
                );
            }
            expectGenerated(
                { enum: ['a', 'b'], not: { const: 'a', pattern: 'b' } },
                { Schema: '"a" | "b"' },
                { strict: false }
            );
            expectGenerated(
                { enum: [1, 2], not: { enum: [1, 2], minimum: 2 } },
                { Schema: '1 | 2' },
                { strict: false }
            );
        });
    });
});
