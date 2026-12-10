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
