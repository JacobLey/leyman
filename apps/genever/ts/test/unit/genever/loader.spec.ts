import type { GeneverError } from 'genever';
import { assert, expect } from '@leyman/expect';
import { genever, GeneverInvalidSchemaError, GeneverUnsupportedError } from 'genever';
import { suite, test } from 'mocha-chain';
import { expectGenerated } from '#test/lib/expect-generated.js';

// eslint-disable-next-line unicorn/prefer-https -- draft-04's own $schema is http
const draft04 = 'http://json-schema.org/draft-04/schema#';

/**
 * Expect genever to reject a schema with an error of a class, at a pointer.
 *
 * @param schema - schema to reject
 * @param errorClass - the error it throws
 * @param message - what the error says, before its pointer
 * @param pointer - JSON Pointer to the problem
 */
const expectError = (
    schema: unknown,
    errorClass: typeof GeneverInvalidSchemaError,
    message: string,
    pointer: string
): void => {
    // eslint-disable-next-line @typescript-eslint/no-confusing-void-expression -- Chai's `assert.throws` returns the error it caught, though its type says `void`
    const error = assert.throws(() => genever(schema)) as unknown as GeneverError;
    expect(error).to.be.instanceOf(errorClass);
    expect(error).to.include({ message: `${message} (at ${pointer})`, pointer });
};

suite('resources and anchors', () => {
    suite('anchors', () => {
        test('a name with a character an anchor cannot have', () => {
            expectError(
                { $defs: { A: { $anchor: 'a b' } } },
                GeneverInvalidSchemaError,
                'Invalid anchor name',
                '#/$defs/A/$anchor'
            );
        });

        test('a value that is not a string, even if it reads as a name', () => {
            for (const anchor of [true, ['a']]) {
                expectError(
                    { $defs: { A: { $anchor: anchor } } },
                    GeneverInvalidSchemaError,
                    'Invalid anchor name',
                    '#/$defs/A/$anchor'
                );
            }
        });

        test('an invalid $dynamicAnchor is reported at it', () => {
            expectError(
                { $defs: { A: { $dynamicAnchor: 'a b' } } },
                GeneverInvalidSchemaError,
                'Invalid anchor name',
                '#/$defs/A/$dynamicAnchor'
            );
        });
    });

    suite('references', () => {
        test('a $ref into a string resolves to nothing', () => {
            expectError(
                {
                    type: 'object',
                    properties: { a: { type: 'string' }, b: { $ref: '#/properties/a/type/0' } },
                },
                GeneverInvalidSchemaError,
                '$ref "#/properties/a/type/0" does not resolve to a schema in the document',
                '#/properties/b/$ref'
            );
        });

        test('a $ref through null resolves to nothing', () => {
            expectError(
                {
                    type: 'object',
                    properties: { a: { enum: [null] }, b: { $ref: '#/properties/a/enum/0/x' } },
                },
                GeneverInvalidSchemaError,
                '$ref "#/properties/a/enum/0/x" does not resolve to a schema in the document',
                '#/properties/b/$ref'
            );
        });

        test('a schema with an $id inside allOf is a resource', () => {
            expectGenerated(
                {
                    allOf: [
                        {
                            $id: 'https://example.test/a',
                            $ref: '#/$defs/X',
                            $defs: { X: { type: 'string' } },
                        },
                    ],
                },
                { Schema: 'string' }
            );
        });

        test("a $ref by the document's own URI", () => {
            // Relative to the default base URI, https://genever.invalid/genever-document
            expectGenerated(
                {
                    type: 'object',
                    properties: { x: { $ref: 'genever-document#/$defs/A' } },
                    $defs: { A: { type: 'string' } },
                },
                { Schema: '{ x?: A }', A: 'string' }
            );
        });

        suite('once the root names itself, the URI it was read from is another document', () => {
            const readFrom = 'https://genever.invalid/genever-document#';

            test('by $id', () => {
                expectError(
                    {
                        $id: 'https://example.test/a.json',
                        type: 'object',
                        properties: { x: { $ref: readFrom } },
                    },
                    GeneverUnsupportedError,
                    `Only references within the same document are supported, found "${readFrom}"`,
                    '#/properties/x/$ref'
                );
            });

            test('by a draft-04 id', () => {
                expectError(
                    {
                        $schema: draft04,
                        id: 'https://example.test/a.json',
                        type: 'object',
                        properties: { x: { $ref: readFrom } },
                    },
                    GeneverUnsupportedError,
                    `Only references within the same document are supported, found "${readFrom}"`,
                    '#/properties/x/$ref'
                );
            });
        });
    });

    suite('invalid', () => {
        test('a schema that is null', () => {
            expectError(null, GeneverInvalidSchemaError, 'Must be an object', '#');
        });

        test('a component schema that is null', () => {
            expectError(
                {
                    openapi: '3.1.0',
                    info: { title: 'API', version: '1.0.0' },
                    components: { schemas: { A: null } },
                },
                GeneverInvalidSchemaError,
                'Must be an object',
                '#/components/schemas/A'
            );
        });

        test('a root $id that is not a URI', () => {
            expectError(
                { $id: 'https://[' },
                GeneverInvalidSchemaError,
                '$id must be a URI without a fragment',
                '#/$id'
            );
        });
    });
});
