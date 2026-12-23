import { expect } from '@leyman/expect';
import { genever, GeneverStrictModeError } from 'genever';
import { suite, test } from 'mocha-chain';
import { expectGenerated } from '#test/lib/expect-generated.js';

// eslint-disable-next-line unicorn/prefer-https -- The drafts' own $schema is http
const draft07 = 'http://json-schema.org/draft-07/schema#';

suite('keywords drafts before 2019-09 lack', () => {
    suite('are ignored', () => {
        for (const [name, $schema] of [
            ['draft-07', draft07],
            // eslint-disable-next-line unicorn/prefer-https -- The drafts' own $schema is http
            ['draft-06', 'http://json-schema.org/draft-06/schema#'],
            ['draft-04', 'https://json-schema.org/draft-04/schema'],
            ['draft-07 hyper-schema', 'https://json-schema.org/draft-07/hyper-schema#'],
        ] as const) {
            test(name, () => {
                expectGenerated(
                    {
                        $schema,
                        type: 'object',
                        properties: { a: { type: 'string' } },
                        unevaluatedProperties: false,
                        minProperties: 2,
                    },
                    { Schema: '{ a?: string; [key: string]: unknown }' },
                    { strict: false, openObjects: true }
                );
            });
        }

        test('each of them', () => {
            expectGenerated(
                {
                    $schema: draft07,
                    type: 'object',
                    properties: {
                        a: { type: 'string' },
                        tuple: {
                            type: 'array',
                            prefixItems: [{ type: 'string' }],
                            items: { type: 'number' },
                            contains: { type: 'number' },
                            minContains: 2,
                            maxContains: 1,
                            unevaluatedItems: false,
                        },
                    },
                    dependentRequired: { a: ['b'] },
                    dependentSchemas: { tuple: { required: ['c'] } },
                    additionalProperties: false,
                },
                { Schema: '{ a?: string; tuple?: number[] }' },
                { strict: false }
            );
        });

        test('in a schema inside one of them', () => {
            expectGenerated(
                {
                    $schema: draft07,
                    type: 'object',
                    properties: {
                        a: {
                            type: 'object',
                            properties: { b: { type: 'string' } },
                            unevaluatedProperties: false,
                        },
                    },
                    required: ['a'],
                },
                { Schema: '{ a: { b?: string; [key: string]: unknown }; [key: string]: unknown }' },
                { strict: false, openObjects: true }
            );
        });

        test('in OpenAPI 3.0', () => {
            expectGenerated(
                {
                    type: 'object',
                    properties: { a: { type: 'string' } },
                    unevaluatedProperties: false,
                    minProperties: 2,
                },
                { Schema: '{ a?: string; [key: string]: unknown }' },
                { strict: false, openApi30: true, openObjects: true }
            );
        });

        test('in strict mode, as unknown keywords', () => {
            expect(() =>
                genever({
                    $schema: draft07,
                    type: 'object',
                    properties: { a: { type: 'string' } },
                    unevaluatedProperties: false,
                })
            )
                .to.throw(GeneverStrictModeError)
                .with.property(
                    'message',
                    'Unknown keyword "unevaluatedProperties" (at #/unevaluatedProperties)'
                );
        });

        test('in strict mode in OpenAPI 3.0', () => {
            expect(() =>
                genever({ type: 'array', prefixItems: [{ type: 'string' }] }, { openApi30: true })
            )
                .to.throw(GeneverStrictModeError)
                .with.property('message', 'Unknown keyword "prefixItems" (at #/prefixItems)');
        });
    });

    suite('are read', () => {
        test('without a $schema', () => {
            expectGenerated(
                {
                    type: 'object',
                    properties: { a: { type: 'string' } },
                    unevaluatedProperties: false,
                },
                { Schema: '{ a?: string }' },
                { openObjects: true }
            );
        });

        test('in 2019-09', () => {
            expectGenerated(
                {
                    $schema: 'https://json-schema.org/draft/2019-09/schema',
                    type: 'object',
                    properties: { a: { type: 'string' } },
                    unevaluatedProperties: false,
                },
                { Schema: '{ a?: string }' },
                { openObjects: true }
            );
        });

        test('in a 2020-12 schema inside one of them', () => {
            expectGenerated(
                {
                    $schema: draft07,
                    type: 'object',
                    properties: { a: { $ref: '#/definitions/A' } },
                    definitions: {
                        A: {
                            $schema: 'https://json-schema.org/draft/2020-12/schema',
                            type: 'object',
                            properties: { b: { type: 'string' } },
                            unevaluatedProperties: false,
                        },
                    },
                },
                { Schema: '{ a?: A; [key: string]: unknown }', A: '{ b?: string }' },
                { openObjects: true }
            );
        });

        test('in a $schema that only ends like draft-07', () => {
            expectGenerated(
                {
                    $schema: `https://example.test/${draft07}`,
                    type: 'object',
                    properties: { a: { type: 'string' } },
                    unevaluatedProperties: false,
                },
                { Schema: '{ a?: string }' },
                { openObjects: true }
            );
        });

        test('in OpenAPI 3.1', () => {
            expectGenerated(
                {
                    openapi: '3.1.0',
                    info: { title: 'API', version: '1.0.0' },
                    paths: {},
                    components: {
                        schemas: {
                            A: {
                                type: 'object',
                                properties: { a: { type: 'string' } },
                                unevaluatedProperties: false,
                            },
                        },
                    },
                },
                { A: '{ a?: string }' },
                { openObjects: true }
            );
        });

        test('the keywords draft-06 and draft-07 added', () => {
            expectGenerated(
                {
                    $schema: 'https://json-schema.org/draft-04/schema#',
                    type: 'object',
                    properties: {
                        a: { const: 'x' },
                        b: { type: 'array', contains: { type: 'string' } },
                    },
                    dependencies: { a: ['b'] },
                    propertyNames: { enum: ['a', 'b'] },
                    additionalProperties: false,
                },
                { Schema: "{ a?: 'x'; b?: unknown[] } & ({ a?: never } | { b: unknown[] })" },
                { strict: false }
            );
        });
    });
});

suite('keywords beside a $ref', () => {
    suite('are ignored', () => {
        for (const [name, $schema] of [
            ['draft-07', draft07],
            // eslint-disable-next-line unicorn/prefer-https -- The drafts' own $schema is http
            ['draft-06', 'http://json-schema.org/draft-06/schema#'],
            ['draft-04', 'https://json-schema.org/draft-04/schema'],
        ] as const) {
            test(name, () => {
                expectGenerated(
                    {
                        $schema,
                        type: 'object',
                        properties: { a: { $ref: '#/definitions/N', type: 'string' } },
                        definitions: { N: { type: 'number' } },
                    },
                    { Schema: '{ a?: N; [key: string]: unknown }', N: 'number' },
                    { strict: false, openObjects: true }
                );
            });
        }

        test('each of them', () => {
            expectGenerated(
                {
                    $schema: draft07,
                    type: 'object',
                    properties: {
                        a: {
                            $ref: '#/definitions/O',
                            type: 'object',
                            properties: { b: { type: 'string' } },
                            required: ['b'],
                            additionalProperties: false,
                            enum: [{ b: 'x' }],
                            allOf: [{ minProperties: 1 }],
                            discriminator: { propertyName: 'b' },
                            not: {},
                        },
                    },
                    definitions: { O: { type: 'object', properties: { c: { type: 'number' } } } },
                    additionalProperties: false,
                },
                { Schema: '{ a?: O }', O: '{ c?: number; [key: string]: unknown }' },
                { strict: false, openObjects: true }
            );
        });

        test('at the root', () => {
            expectGenerated(
                {
                    $schema: draft07,
                    $ref: '#/definitions/S',
                    maxLength: 2,
                    const: 'x',
                    definitions: { S: { type: 'string' } },
                },
                { Schema: 'S', S: 'string' },
                { strict: false }
            );
        });

        test('in a schema inside one of them', () => {
            expectGenerated(
                {
                    $schema: draft07,
                    type: 'object',
                    properties: {
                        a: {
                            type: 'object',
                            properties: { b: { $ref: '#/definitions/S', enum: ['x'] } },
                            additionalProperties: false,
                        },
                    },
                    definitions: { S: { type: 'string' } },
                    additionalProperties: false,
                },
                { Schema: '{ a?: { b?: S } }', S: 'string' },
                { strict: false }
            );
        });

        test('in OpenAPI 3.0', () => {
            expectGenerated(
                {
                    openapi: '3.0.3',
                    info: { title: 'API', version: '1.0.0' },
                    paths: {},
                    components: {
                        schemas: {
                            A: { type: 'string' },
                            B: {
                                type: 'object',
                                properties: {
                                    a: {
                                        $ref: '#/components/schemas/A',
                                        enum: ['x'],
                                        nullable: true,
                                    },
                                },
                                additionalProperties: false,
                            },
                        },
                    },
                },
                { A: 'string', B: '{ a?: A }' },
                { strict: false }
            );
        });

        test('in strict mode, reported in code unit order', () => {
            expect(() =>
                genever({
                    $schema: draft07,
                    type: 'object',
                    properties: {
                        a: { $ref: '#/definitions/S', title: 'A', minLength: 1, maxLength: 2 },
                    },
                    definitions: { S: { type: 'string' } },
                })
            )
                .to.throw(GeneverStrictModeError)
                .with.property(
                    'message',
                    [
                        'Keyword "maxLength" beside "$ref" is ignored in draft-07 (at #/properties/a/maxLength)',
                        'and 1 more:',
                        '- Keyword "minLength" beside "$ref" is ignored in draft-07 (at #/properties/a/minLength)',
                    ].join('\n')
                );
        });

        test('in strict mode in OpenAPI 3.0', () => {
            expect(() =>
                genever(
                    {
                        type: 'object',
                        properties: { a: { $ref: '#/definitions/S', nullable: true } },
                        definitions: { S: { type: 'string' } },
                    },
                    { openApi30: true }
                )
            )
                .to.throw(GeneverStrictModeError)
                .with.property(
                    'message',
                    'Keyword "nullable" beside "$ref" is ignored in OpenAPI 3.0 (at #/properties/a/nullable)'
                );
        });

        test('in strict mode without failing on annotations and identifiers', () => {
            expectGenerated(
                {
                    $schema: draft07,
                    $id: 'https://example.test/schema.json',
                    $comment: 'a string',
                    $ref: '#/definitions/S',
                    title: 'A',
                    description: 'A string',
                    default: 'x',
                    examples: ['x'],
                    readOnly: true,
                    writeOnly: false,
                    deprecated: false,
                    'x-a': 1,
                    definitions: { S: { type: 'string' } },
                },
                { Schema: 'S', S: 'string' }
            );
        });

        test('in strict mode without failing on OpenAPI annotations', () => {
            expectGenerated(
                {
                    openapi: '3.0.3',
                    info: { title: 'API', version: '1.0.0' },
                    paths: {},
                    components: {
                        schemas: {
                            A: { type: 'string' },
                            B: {
                                $ref: '#/components/schemas/A',
                                example: 'x',
                                externalDocs: { url: 'https://example.test' },
                                xml: { name: 'b' },
                            },
                        },
                    },
                },
                { A: 'string', B: 'A' }
            );
        });
    });

    suite('apply', () => {
        test('without a $schema', () => {
            expectGenerated(
                {
                    type: 'object',
                    properties: { a: { $ref: '#/$defs/S', enum: ['x', 'y'] } },
                    $defs: { S: { type: 'string' } },
                    additionalProperties: false,
                },
                { Schema: "{ a?: 'x' | 'y' }", S: 'string' }
            );
        });

        test('in 2019-09', () => {
            expectGenerated(
                {
                    $schema: 'https://json-schema.org/draft/2019-09/schema',
                    type: 'object',
                    properties: { a: { $ref: '#/$defs/S', enum: ['x', 'y'] } },
                    $defs: { S: { type: 'string' } },
                    additionalProperties: false,
                },
                { Schema: "{ a?: 'x' | 'y' }", S: 'string' }
            );
        });

        test('in a 2020-12 schema inside a draft-07 one', () => {
            expectGenerated(
                {
                    $schema: draft07,
                    type: 'object',
                    properties: { a: { $ref: '#/definitions/A' } },
                    definitions: {
                        A: {
                            $schema: 'https://json-schema.org/draft/2020-12/schema',
                            $ref: '#/definitions/S',
                            enum: ['x'],
                        },
                        S: { type: 'string' },
                    },
                    additionalProperties: false,
                },
                { Schema: '{ a?: A }', A: "'x'", S: 'string' }
            );
        });

        test('in OpenAPI 3.1', () => {
            expectGenerated(
                {
                    openapi: '3.1.0',
                    info: { title: 'API', version: '1.0.0' },
                    paths: {},
                    components: {
                        schemas: {
                            A: { type: 'string' },
                            B: { $ref: '#/components/schemas/A', enum: ['x'] },
                        },
                    },
                },
                { A: 'string', B: "'x'" }
            );
        });
    });
});
