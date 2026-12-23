import { expect } from '@leyman/expect';
import {
    genever,
    GeneverInvalidSchemaError,
    GeneverStrictModeError,
    GeneverUnsupportedError,
} from 'genever';
import { suite, test } from 'mocha-chain';
import { expectGenerated } from '#test/lib/expect-generated.js';
import { typeCheck } from '#test/lib/type-check.js';

const document = (openapi: string, schemas: Record<string, unknown>): unknown => ({
    openapi,
    info: { title: 'API', version: '1.0.0' },
    paths: {},
    components: { schemas },
});

suite('OpenAPI documents', () => {
    test('every component schema is a type', () => {
        expectGenerated(
            document('3.1.0', {
                User: {
                    type: 'object',
                    properties: {
                        name: { type: ['string', 'null'] },
                        address: { $ref: '#/components/schemas/Address' },
                    },
                    required: ['name'],
                },
                Address: { type: 'object', properties: { city: { type: 'string' } } },
            }),
            { User: '{ name: string | null; address?: Address }', Address: '{ city?: string }' }
        );
    });

    test('OpenAPI 3.0 schemas', () => {
        expectGenerated(
            document('3.0.3', {
                Name: { type: 'string', nullable: true, example: 'Ada' },
            }),
            { Name: 'string | null' }
        );
    });

    suite('nullable', () => {
        const expectNullable = (schema: Record<string, unknown>, expected: string): void => {
            expectGenerated(document('3.0.3', { Value: schema }), { Value: expected });
        };

        test('an enum with null', () => {
            expectNullable(
                { type: 'string', nullable: true, enum: ['a', 'b', null] },
                '"a" | "b" | null'
            );
        });

        test('an enum with null in an allOf member', () => {
            expectNullable(
                { type: 'string', nullable: true, allOf: [{ enum: ['a', null] }] },
                '"a" | null'
            );
        });

        test('a keyword of the type in an allOf member', () => {
            expectNullable(
                { type: 'string', nullable: true, allOf: [{ pattern: '^a' }] },
                // eslint-disable-next-line no-template-curly-in-string -- A template literal type, as TypeScript source
                '`a${string}` | null'
            );
        });

        test('an enum or const without null does not allow it', () => {
            for (const values of [{ enum: ['a'] }, { const: 'a' }]) {
                const schema = document('3.0.3', {
                    Value: { type: 'string', nullable: true, ...values },
                });

                expectGenerated(schema, { Value: '"a"' }, { strict: false });
                expect(() => genever(schema)).to.throw(
                    GeneverStrictModeError,
                    '"nullable" has no effect, as the enum or const does not include null (at #/components/schemas/Value/nullable)'
                );
            }
        });

        test('null in an enum that is not nullable is never valid', () => {
            expect(() =>
                genever(
                    document('3.0.3', {
                        Value: { type: 'string', nullable: false, enum: ['a', null] },
                    })
                )
            ).to.throw(GeneverStrictModeError, 'null is never valid');
        });
    });

    test('number formats', () => {
        for (const version of ['3.0.3', '3.1.0']) {
            expectGenerated(
                document(version, {
                    Pet: {
                        type: 'object',
                        properties: {
                            id: { type: 'integer', format: 'int64' },
                            age: { type: 'integer', format: 'int32' },
                            weight: { type: 'number', format: 'float' },
                            height: { type: 'number', format: 'double' },
                        },
                        required: ['id', 'age', 'weight', 'height'],
                    },
                }),
                { Pet: '{ id: number; age: number; weight: number; height: number }' }
            );
        }
    });

    test('OpenAPI keywords', () => {
        expectGenerated(
            document('3.1.0', {
                Pet: {
                    oneOf: [
                        { $ref: '#/components/schemas/Cat' },
                        { $ref: '#/components/schemas/Dog' },
                    ],
                    discriminator: { propertyName: 'kind' },
                    externalDocs: { url: 'https://example.com' },
                },
                Cat: {
                    type: 'object',
                    properties: { kind: { const: 'cat' } },
                    required: ['kind'],
                    xml: { name: 'cat' },
                    example: { kind: 'cat' },
                },
                Dog: { type: 'object', properties: { kind: { const: 'dog' } }, required: ['kind'] },
            }),
            { Pet: 'Cat | Dog', Cat: '{ kind: "cat" }', Dog: '{ kind: "dog" }' }
        );
    });

    test('nullable is OpenAPI 3.0 only', () => {
        expect(() =>
            genever(document('3.1.0', { Name: { type: 'string', nullable: true } }))
        ).to.throw(GeneverStrictModeError);
    });

    test('a document without schemas has no types', () => {
        const source = genever({ openapi: '3.1.0', info: { title: 'API', version: '1.0.0' } });

        expect(typeCheck({ 'generated.ts': source })).to.deep.equal([]);
        expect(source).not.to.contain('export');
    });

    test('discriminator needs a propertyName', () => {
        expect(() =>
            genever(document('3.1.0', { Pet: { oneOf: [true], discriminator: { mapping: {} } } }))
        ).to.throw(GeneverInvalidSchemaError);
    });

    suite('discriminator', () => {
        const cat = { type: 'object', properties: { kind: { const: 'cat' } }, required: ['kind'] };
        const dog = { type: 'object', properties: { kind: { const: 'dog' } }, required: ['kind'] };
        const pets = (pet: Record<string, unknown>, others: Record<string, unknown> = {}) =>
            document('3.1.0', { Pet: pet, Cat: cat, Dog: dog, ...others });
        const branches = [
            { $ref: '#/components/schemas/Cat' },
            { $ref: '#/components/schemas/Dog' },
        ];

        test('every branch requires the property', () => {
            expect(() =>
                genever(pets({ oneOf: branches, discriminator: { propertyName: 'kind' } }))
            ).not.to.throw();
        });

        test('the schema requires the property', () => {
            expect(() =>
                genever(
                    pets({
                        type: 'object',
                        properties: { kind: { type: 'string' } },
                        required: ['kind'],
                        anyOf: [{ properties: { a: true } }, { properties: { b: true } }],
                        discriminator: { propertyName: 'kind' },
                    })
                )
            ).not.to.throw();
        });

        test('a branch requires it through allOf', () => {
            const base = {
                type: 'object',
                properties: { kind: { type: 'string' } },
                required: ['kind'],
            };
            expect(() =>
                genever(
                    document('3.0.3', {
                        Base: base,
                        Pet: {
                            oneOf: [{ $ref: '#/components/schemas/Cat' }],
                            discriminator: { propertyName: 'kind' },
                        },
                        Cat: { allOf: [{ $ref: '#/components/schemas/Base' }] },
                    })
                )
            ).not.to.throw();
        });

        suite('its mapping gives each branch its values', () => {
            const tagged = (kind: Record<string, unknown>): Record<string, unknown> => ({
                type: 'object',
                properties: { kind },
                required: ['kind'],
            });
            const mapping = {
                cat: '#/components/schemas/Cat',
                kitten: 'Cat',
                dog: '#/components/schemas/Dog',
            };
            const mapped = { oneOf: branches, discriminator: { mapping, propertyName: 'kind' } };

            test('where the property is any string', () => {
                for (const [openApi, keyword] of [
                    ['3.0.3', 'oneOf'],
                    ['3.1.0', 'anyOf'],
                ] as const) {
                    expectGenerated(
                        document(openApi, {
                            Base: tagged({ type: 'string', description: 'Which pet' }),
                            Pet: { discriminator: mapped.discriminator, [keyword]: branches },
                            Cat: { allOf: [{ $ref: '#/components/schemas/Base' }] },
                            Dog: tagged({ type: 'string' }),
                        }),
                        { Pet: '{ kind: "cat" | "kitten" } | { kind: "dog" }' }
                    );
                }
            });

            test('where the property is one of the values of every branch', () => {
                expectGenerated(
                    document('3.0.3', {
                        Kind: { type: 'string', enum: ['cat', 'dog', 'kitten'] },
                        Pet: mapped,
                        Cat: tagged({ $ref: '#/components/schemas/Kind' }),
                        Dog: tagged({ $ref: '#/components/schemas/Kind' }),
                    }),
                    { Pet: '{ kind: "cat" | "kitten" } | { kind: "dog" }' }
                );
            });

            test('leaving a property that is not required optional', () => {
                expectGenerated(
                    document('3.0.3', {
                        Pet: mapped,
                        Cat: { type: 'object', properties: { kind: { type: 'string' } } },
                        Dog: tagged({ type: 'string' }),
                    }),
                    { Pet: '{ kind?: "cat" | "kitten" } | { kind: "dog" }' },
                    { strict: false }
                );
            });

            test('unless the property says otherwise, or the branch is not mapped', () => {
                expectGenerated(
                    document('3.1.0', {
                        Pet: {
                            oneOf: [
                                ...branches,
                                { $ref: '#/components/schemas/Bird' },
                                { $ref: '#/components/schemas/Fish' },
                                { $ref: '#/components/schemas/Any' },
                                tagged({ type: 'string' }),
                                false,
                            ],
                            discriminator: {
                                propertyName: 'kind',
                                mapping: { ...mapping, fish: 'Fish', any: 'Any', lost: 'Lost' },
                            },
                        },
                        Cat: tagged({ const: 'feline' }),
                        Dog: tagged({ type: 'string', pattern: '^dog-' }),
                        Bird: tagged({ type: 'string' }),
                        Fish: { type: 'object', additionalProperties: false },
                        Any: true,
                    }),
                    {
                        // eslint-disable-next-line no-template-curly-in-string -- A template literal type, as TypeScript source
                        Pet: '{ kind: "feline" } | { kind: `dog-${string}` } | { kind: string } | Record<string, never> | unknown',
                    },
                    { strict: false }
                );
            });

            test('in OpenAPI only, as JSON Schema has no mapping', () => {
                expectGenerated(
                    {
                        ...mapped,
                        oneOf: [{ $ref: '#/$defs/Cat' }],
                        discriminator: { propertyName: 'kind', mapping: { cat: '#/$defs/Cat' } },
                        $defs: { Cat: tagged({ type: 'string' }) },
                    },
                    { Schema: '{ kind: string }' }
                );
            });
        });

        test('a branch does not require the property', () => {
            expect(() =>
                genever(
                    pets({
                        oneOf: [...branches, { type: 'object' }],
                        discriminator: { propertyName: 'kind' },
                    })
                )
            ).to.throw(GeneverStrictModeError, 'must be required');
        });

        test('without branches, the schema must require it', () => {
            expect(() =>
                genever(pets({ type: 'object', discriminator: { propertyName: 'kind' } }))
            ).to.throw(GeneverStrictModeError, 'must be required');
        });

        test('a branch that refers to itself does not require it', () => {
            expect(() =>
                genever(
                    pets(
                        {
                            oneOf: [{ $ref: '#/components/schemas/Loop' }],
                            discriminator: { propertyName: 'kind' },
                        },
                        { Loop: { allOf: [{ $ref: '#/components/schemas/Loop' }] } }
                    ),
                    { strict: false }
                )
            ).not.to.throw();
        });

        test('a broken reference is reported as such', () => {
            expect(() =>
                genever(pets({ oneOf: [{ $ref: 1 }], discriminator: { propertyName: 'kind' } }))
            ).to.throw(GeneverInvalidSchemaError, '$ref must be a string');
        });

        test('mapping targets exist', () => {
            expect(() =>
                genever(
                    pets({
                        oneOf: branches,
                        discriminator: {
                            propertyName: 'kind',
                            mapping: { cat: 'Cat', dog: '#/components/schemas/Dog' },
                        },
                    })
                )
            ).not.to.throw();
        });

        for (const target of ['Fish', '#/components/schemas/Fish']) {
            test(`a mapping target that does not exist: ${target}`, () => {
                expect(() =>
                    genever(
                        pets({
                            oneOf: branches,
                            discriminator: { propertyName: 'kind', mapping: { fish: target } },
                        })
                    )
                ).to.throw(GeneverStrictModeError, 'does not exist');
            });
        }

        test('not checked outside strict mode', () => {
            expect(() =>
                genever(
                    pets({
                        oneOf: [{ type: 'object' }],
                        discriminator: { propertyName: 'kind', mapping: { fish: 'Fish' } },
                    }),
                    { strict: false }
                )
            ).not.to.throw();
        });
    });

    test('components must be an object', () => {
        expect(() => genever({ openapi: '3.1.0', components: [] })).to.throw(
            GeneverInvalidSchemaError
        );
    });

    test('other versions are not supported', () => {
        expect(() => genever({ openapi: '2.0' })).to.throw(GeneverUnsupportedError);
    });

    test('version must be a string of three numbers', () => {
        // Unquoted in YAML, 3.1 is a number
        for (const [openapi, found] of [
            [3.1, '3.1'],
            ['3.1', '"3.1"'],
            ['3', '"3"'],
            [null, 'null'],
        ] as const) {
            expect(() => genever({ openapi })).to.throw(
                GeneverInvalidSchemaError,
                `openapi must be a version in quotes, such as "3.1.0", found ${found} (at #/openapi)`
            );
        }
    });

    test('Swagger 2.0 is not supported', () => {
        for (const swagger of ['2.0', 2]) {
            for (const isStrict of [true, false]) {
                expect(() =>
                    genever(
                        { swagger, definitions: { A: { type: 'string' } } },
                        { strict: isStrict }
                    )
                ).to.throw(
                    GeneverUnsupportedError,
                    'Swagger 2.0 documents are not supported: convert it to OpenAPI 3.0 or 3.1 (at #/swagger)'
                );
            }
        }
        expectGenerated(
            { type: 'object', properties: { swagger: { const: '2.0' } } },
            { Schema: '{ swagger?: "2.0" }' }
        );
    });

    test('OpenAPI keywords outside a document', () => {
        expectGenerated(
            { type: 'string', nullable: true, xml: { name: 'name' } },
            { Schema: 'string | null' },
            { openApi30: true }
        );
    });
});
