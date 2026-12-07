import { assert, expect } from '@leyman/expect';
import { genever, GeneverInvalidSchemaError, GeneverStrictModeError } from 'genever';
import { suite, test } from 'mocha-chain';
import { expectGenerated } from '#test/lib/expect-generated.js';

// eslint-disable-next-line unicorn/prefer-https -- draft-04's own $schema is http
const draft04 = 'http://json-schema.org/draft-04/schema#';

suite('draft-04', () => {
    test('id names an embedded resource', () => {
        expectGenerated(
            {
                $schema: draft04,
                type: 'object',
                properties: { item: { $ref: 'https://example.test/item' } },
                definitions: { Item: { id: 'https://example.test/item', type: 'string' } },
            },
            { Schema: '{ item?: Item }', Item: 'string' }
        );
    });

    test('a root id is the base URI', () => {
        expectGenerated(
            {
                $schema: draft04,
                id: 'https://example.test/schemas/root.json',
                type: 'object',
                properties: { a: { $ref: 'root.json#/definitions/A' } },
                definitions: { A: { type: 'string' } },
            },
            { Schema: '{ a?: A }', A: 'string' }
        );
    });

    test('an id of a fragment is an anchor', () => {
        expectGenerated(
            {
                $schema: draft04,
                type: 'object',
                properties: { a: { $ref: '#thing' } },
                definitions: { Thing: { id: '#thing', type: 'number' } },
            },
            { Schema: '{ a?: Thing }', Thing: 'number' }
        );
    });

    test('a draft-04 schema inside a 2020-12 one', () => {
        expectGenerated(
            {
                type: 'object',
                properties: { item: { $ref: 'https://example.test/item' } },
                $defs: {
                    Legacy: {
                        $schema: draft04,
                        definitions: {
                            Item: { id: 'https://example.test/item', type: 'string' },
                        },
                    },
                },
            },
            { Schema: '{ item?: Item }', Item: 'string' }
        );
    });

    test('an invalid id', () => {
        expect(() => genever({ $schema: draft04, definitions: { A: { id: 'a#b' } } }))
            .to.throw(GeneverInvalidSchemaError, /id must be a URI/v)
            .with.property('pointer', '#/definitions/A/id');
    });

    test('boolean exclusive bounds', () => {
        expectGenerated(
            {
                $schema: draft04,
                type: 'number',
                minimum: 1,
                maximum: 1,
                exclusiveMaximum: true,
            },
            { Schema: 'never' },
            { strict: false }
        );
    });

    test('$schema without the empty fragment', () => {
        expectGenerated(
            { $schema: draft04.slice(0, -1), id: 'https://example.test/a', type: 'string' },
            { Schema: 'string' }
        );
    });

    suite('outside draft-04', () => {
        for (const [name, $schema] of [
            ['a $schema that only ends like draft-04', `https://example.test/${draft04}`],
            ['a $schema that only starts like draft-04', `${draft04}2020-12`],
        ] as const) {
            test(name, () => {
                // eslint-disable-next-line @typescript-eslint/no-confusing-void-expression -- Chai's `assert.throws` returns the error it caught, though its type says `void`
                const error = assert.throws(() =>
                    genever({ $schema, id: 'https://example.test/a', type: 'string' })
                ) as unknown;
                expect(error).to.be.instanceOf(GeneverStrictModeError);
                expect(error).to.include({
                    message: 'Unknown keyword "id" (at #/id)',
                    pointer: '#/id',
                });
            });
        }

        test('id is an unknown keyword', () => {
            expect(() => genever({ type: 'string', id: 'https://example.test/a' }))
                .to.throw(GeneverStrictModeError, /Unknown keyword "id"/v)
                .with.property('pointer', '#/id');
        });

        test('id names nothing', () => {
            expect(() =>
                genever(
                    {
                        $schema: 'https://json-schema.org/draft/2020-12/schema',
                        type: 'object',
                        properties: { a: { $ref: 'https://example.test/a' } },
                        $defs: { A: { id: 'https://example.test/a' } },
                    },
                    { strict: false }
                )
            ).to.throw(/Only references within the same document/v);
        });

        test('exclusive bounds are numbers', () => {
            expect(() => genever({ type: 'number', minimum: 1, exclusiveMinimum: true }))
                .to.throw(GeneverInvalidSchemaError, /Must be a number/v)
                .with.property('pointer', '#/exclusiveMinimum');
        });
    });
});
