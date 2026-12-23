import type { StandardJSONSchemaV1 } from '@standard-schema/spec';
import type { JsonSchema, NestableSchema, OpenApi30JsonSchema, Schema, SchemaType } from 'juniper';
import { expectTypeOf } from 'expect-type';
import { expect } from '@leyman/expect';
import {
    arraySchema,
    components,
    customSchema,
    defineRecursive,
    enumSchema,
    isSchema,
    mergeSchema,
    nullSchema,
    numberSchema,
    NumberSchema,
    objectSchema,
    stringSchema,
    tupleSchema,
} from 'juniper';
import { suite, test } from 'mocha-chain';
import { compile } from '#test/ajv.js';

// Schema itself is an abstract class, so use NumberSchema
suite('schema', () => {
    suite('create', () => {
        test('constructor', () => {
            const schema = new NumberSchema();
            expectTypeOf(schema).toExtend<Schema<number>>();
            expect(schema).to.be.an.instanceOf(NumberSchema);
        });

        test('create', () => {
            const schema = NumberSchema.create();
            expectTypeOf(schema).toExtend<Schema<number>>();
            expect(schema).to.be.an.instanceOf(NumberSchema);
        });

        test('method', () => {
            const schema = numberSchema();
            expectTypeOf(schema).toExtend<Schema<number>>();
            expect(schema).to.be.an.instanceOf(NumberSchema);
        });
    });

    test('A default in the constructor does not narrow the type', () => {
        const text = stringSchema({ default: 'abc' });
        const limit = numberSchema({ type: 'integer', minimum: 1, default: 20 });
        const list = arraySchema({ items: stringSchema(), default: ['a'] });
        const point = objectSchema({
            properties: { x: numberSchema() },
            required: ['x'],
            default: { x: 1 },
        });

        expectTypeOf<SchemaType<typeof text>>().toEqualTypeOf<string>();
        expectTypeOf<SchemaType<typeof limit>>().toEqualTypeOf<number>();
        expectTypeOf<SchemaType<typeof list>>().toEqualTypeOf<string[]>();
        expectTypeOf<SchemaType<typeof point>>().toEqualTypeOf<{ x: number }>();
        expect(limit.default(4).toJSON()).to.deep.equal({
            type: 'integer',
            minimum: 1,
            default: 4,
        });
        expect(text.toJSON()).to.deep.equal({ type: 'string', default: 'abc' });
        expect(list.toJSON().default).to.deep.equal(['a']);
        expect(point.toJSON().default).to.deep.equal({ x: 1 });
        // @ts-expect-error
        stringSchema({ default: 1 });
        // @ts-expect-error
        enumSchema({ enum: ['a', 'b'] as const, default: 'c' });
    });

    suite('isSchema', () => {
        test('Schema instances', () => {
            expect(isSchema(numberSchema())).to.equal(true);
            expect(isSchema(mergeSchema())).to.equal(true);
        });

        test('Non-schemas', () => {
            for (const value of [numberSchema().toJSON(), {}, null, 'number', NumberSchema]) {
                expect(isSchema(value)).to.equal(false);
            }
        });

        test('Narrows type', () => {
            expectTypeOf(isSchema<number>).guards.toEqualTypeOf<Schema<number>>();
        });
    });

    suite('NestableSchema', () => {
        test('Annotated schemas nest in other schemas', () => {
            interface Item {
                id: number;
                name?: string;
            }
            const item: NestableSchema<Item> = objectSchema({
                properties: { id: numberSchema(), name: stringSchema() },
                required: ['id'],
            });
            const list = arraySchema(item);
            const wrapper = objectSchema({ properties: { item }, required: ['item'] });

            expect(list.toJSON()).to.deep.equal({ type: 'array', items: item.toJSON() });
            expect(wrapper.toJSON()).to.deep.equal({
                type: 'object',
                properties: { item: item.toJSON() },
                required: ['item'],
            });
            expectTypeOf<SchemaType<typeof list>>().toEqualTypeOf<Item[]>();
            expectTypeOf<SchemaType<typeof wrapper>>().toEqualTypeOf<{ item: Item }>();
        });
    });

    suite('keywords', () => {
        suite('options', () => {
            test('success', () => {
                const json = numberSchema({
                    title: '<title>',
                    description: '<description>',
                    deprecated: true,
                    readOnly: true,
                    writeOnly: true,
                }).toJSON();

                expect(json).to.deep.equal({
                    type: 'number',
                    title: '<title>',
                    description: '<description>',
                    deprecated: true,
                    readOnly: true,
                    writeOnly: true,
                });
                const validator = compile(json);
                expectTypeOf<SchemaType<typeof json>>().toEqualTypeOf<number>();
                expect(validator(123)).to.equal(true);
            });

            test('Unset options', () => {
                const json = numberSchema({
                    title: '<title>',
                    description: '<description>',
                    deprecated: true,
                    readOnly: true,
                    writeOnly: true,
                })
                    .title(null)
                    .description(null)
                    .deprecated(false)
                    .readOnly(false)
                    .writeOnly(false)
                    .toJSON();

                expect(json).to.deep.equal({
                    type: 'number',
                });
            });

            test('Empty options are kept', () => {
                const json = numberSchema({ title: '', description: '' }).toJSON();

                expect(json).to.deep.equal({
                    type: 'number',
                    title: '',
                    description: '',
                });
            });
        });

        test('methods', () => {
            const schema = numberSchema()
                .title('<title>')
                .description('<description>')
                .deprecated(true)
                .readOnly(true)
                .writeOnly(true)
                .example(1)
                .example(2)
                .metadata('xCustomVal', 123)
                .metadata({
                    customKeyword: 'foobar',
                })
                .toJSON();

            expect(schema).to.deep.equal({
                type: 'number',
                title: '<title>',
                description: '<description>',
                deprecated: true,
                readOnly: true,
                writeOnly: true,
                examples: [1, 2],
                xCustomVal: 123,
                customKeyword: 'foobar',
            });
        });

        test('immutable', () => {
            const schema = numberSchema().title('<title>');
            const updatedSchema = schema.description('<description>');

            expect(schema).to.not.equal(updatedSchema);
        });
    });

    suite('toJSON', () => {
        test('Metadata values are kept as they are', () => {
            expect(
                stringSchema().metadata({ 'x-null': null, 'x-undefined': undefined }).toJSON()
            ).to.deep.equal({ type: 'string', 'x-null': null, 'x-undefined': undefined });
        });

        test('Modifying the output does not modify the schema', () => {
            const tags = ['a'];
            const created = new URL('https://example.com');
            const schema = objectSchema({ properties: { a: true, b: true } })
                .dependentRequired('a', ['b'])
                .examples([{ a: 1, b: 2 }])
                .metadata({ tags, created })
                .default(
                    Object.assign(Object.create(null) as { a: number; b: number }, { a: 1, b: 2 })
                )
                .define('Tagged');
            const wrapper = objectSchema({ properties: { first: schema, second: schema } });
            const expected = JSON.stringify(wrapper.toJSON());

            const json = wrapper.toJSON() as {
                $defs: Record<
                    string,
                    {
                        dependentRequired: Record<string, string[]>;
                        examples: unknown[];
                        tags: string[];
                        created: URL;
                        default: { a: number };
                    }
                >;
                properties: Record<string, { $ref: string }>;
            };
            const tagged = json.$defs.Tagged!;
            tagged.dependentRequired.a!.push('c');
            tagged.examples.push({ b: 2 });
            tagged.tags.push('b');
            tagged.default.a = 2;
            // Only plain objects and arrays are copied
            expect(tagged.created).to.equal(created);
            json.properties.first!.$ref = '#/elsewhere';
            const definitions = components([wrapper]) as Record<string, { title?: string }>;
            definitions.Tagged!.title = 'Changed';

            expect(JSON.stringify(wrapper.toJSON())).to.equal(expected);
            expect(JSON.stringify(components([wrapper]))).to.not.include('Changed');
            expect(tags).to.deep.equal(['a']);
            expect(json.properties.second).to.deep.equal({ $ref: '#/$defs/Tagged' });
        });

        test('OpenAPI 3.0 output has its own type', () => {
            const schema = stringSchema().define('Name');

            expectTypeOf(schema.toJSON()).toEqualTypeOf<JsonSchema<string>>();
            expectTypeOf(schema.toJSON({ openApi30: false })).toEqualTypeOf<JsonSchema<string>>();
            expectTypeOf(schema.toJSON({ openApi30: true })).toEqualTypeOf<
                OpenApi30JsonSchema<string>
            >();
            expectTypeOf(components([schema])).toEqualTypeOf<Record<string, JsonSchema<unknown>>>();
            expectTypeOf(components([schema], { openApi30: true })).toEqualTypeOf<
                Record<string, OpenApi30JsonSchema<unknown>>
            >();
            expectTypeOf(customSchema<number>().toJSON({ openApi30: true })).toEqualTypeOf<
                OpenApi30JsonSchema<number>
            >();

            const options: { openApi30: boolean } = { openApi30: true };
            expectTypeOf(schema.toJSON(options)).toEqualTypeOf<JsonSchema<string>>();
            expect(schema.toJSON({ openApi30: true })).to.deep.equal({
                $ref: '#/components/schemas/Name',
            });
        });

        test('With schema', () => {
            const schema = numberSchema().toJSON({
                schema: true,
            });

            expect(schema).to.deep.equal({
                $schema: 'https://json-schema.org/draft/2020-12/schema',
                type: 'number',
            });
        });

        test('id', () => {
            const schema = numberSchema().toJSON({
                id: '<id>',
            });

            expect(schema).to.deep.equal({
                $id: '<id>',
                type: 'number',
            });
        });

        test('openApi30', () => {
            const schema = numberSchema().example(1).example(2).toJSON({
                id: '<id>',
                openApi30: true,
            });

            expect(schema).to.deep.equal({
                type: 'number',
                example: 1,
            });
        });

        test('type', () => {
            const sym = Symbol('sym');
            type CustomNumber = number & {
                [sym]?: typeof sym;
            };
            type CustomString = string & {
                [sym]?: typeof sym;
            };

            // @ts-expect-error
            stringSchema().startsWith('abc').cast<CustomString>();

            const schema = mergeSchema().oneOf([
                numberSchema().cast<CustomNumber>(),
                stringSchema().minLength(5).startsWith('abc').cast<`abc${string}` & CustomString>(),
            ]);
            expectTypeOf<SchemaType<typeof schema>>().toEqualTypeOf<
                CustomNumber | (`abc${string}` & CustomString)
            >();
            // eslint-disable-next-line @typescript-eslint/no-unused-vars -- Only its type is asserted
            const json = schema.toJSON();
            expectTypeOf<SchemaType<typeof json>>().toEqualTypeOf<
                CustomNumber | (`abc${string}` & CustomString)
            >();
        });

        suite('With subschemas', () => {
            suite('Base is not nullable', () => {
                test('If + Else are nullable', () => {
                    const schema = numberSchema<-1 | 4 | 7 | 12>()
                        .if(numberSchema<-1 | 4>().nullable().maximum(5), {
                            else: numberSchema<12>().minimum(10).nullable(),
                        })
                        .not(numberSchema().minimum(15));

                    expectTypeOf<SchemaType<typeof schema>>().toEqualTypeOf<-1 | 4 | 12>();

                    expect(schema.toJSON()).to.deep.equal({
                        type: 'number',
                        if: {
                            maximum: 5,
                        },
                        else: {
                            minimum: 10,
                        },
                        not: {
                            minimum: 15,
                        },
                    });
                    const validator = compile(schema.toJSON());
                    expect(validator(4.5)).to.equal(true);
                    expect(validator(12)).to.equal(true);
                    expect(validator(null)).to.equal(false);

                    expect(schema.toJSON({ openApi30: true })).to.deep.equal({
                        type: 'number',
                        anyOf: [
                            {
                                maximum: 5,
                            },
                            {
                                minimum: 10,
                            },
                        ],
                        not: {
                            minimum: 15,
                        },
                    });
                    const oaValidator = compile(schema.toJSON({ openApi30: true }));
                    expect(oaValidator(4.5)).to.equal(true);
                    expect(oaValidator(12)).to.equal(true);
                    expect(oaValidator(null)).to.equal(false);

                    expectTypeOf(schema.nullable().toJSON()).toEqualTypeOf<
                        JsonSchema<-1 | 4 | 12 | null>
                    >();
                    expectTypeOf(
                        schema.not(numberSchema().nullable()).nullable().toJSON()
                    ).toEqualTypeOf<JsonSchema<-1 | 4 | 12>>();
                });

                test('If + Then + Else are nullable', () => {
                    const schema = numberSchema<-1 | 4 | 7 | 12>().if(
                        numberSchema<-1 | 4>().nullable().maximum(5),
                        {
                            then: numberSchema({ type: 'integer' }).nullable(),
                            else: numberSchema<12>().minimum(10).nullable(),
                        }
                    );

                    expectTypeOf<SchemaType<typeof schema>>().toEqualTypeOf<-1 | 4 | 12>();

                    expect(schema.toJSON()).to.deep.equal({
                        type: 'number',
                        allOf: [
                            {
                                if: {
                                    maximum: 5,
                                },
                                then: {
                                    type: 'integer',
                                },
                                else: {
                                    minimum: 10,
                                },
                            },
                        ],
                    });
                    const validator = compile(schema.toJSON());
                    expect(validator(4)).to.equal(true);
                    expect(validator(4.5)).to.equal(false);
                    expect(validator(7)).to.equal(false);
                    expect(validator(12)).to.equal(true);
                    expect(validator(null)).to.equal(false);

                    expect(schema.toJSON({ openApi30: true })).to.deep.equal({
                        type: 'number',
                        anyOf: [
                            {
                                not: {
                                    maximum: 5,
                                },
                            },
                            {
                                type: 'integer',
                            },
                        ],
                        allOf: [
                            {
                                anyOf: [
                                    {
                                        maximum: 5,
                                    },
                                    {
                                        minimum: 10,
                                    },
                                ],
                            },
                        ],
                    });
                    const oaValidator = compile(schema.toJSON({ openApi30: true }));
                    expect(oaValidator(4)).to.equal(true);
                    expect(oaValidator(4.5)).to.equal(false);
                    expect(oaValidator(7)).to.equal(false);
                    expect(oaValidator(12)).to.equal(true);
                    expect(oaValidator(null)).to.equal(false);

                    expectTypeOf(schema.nullable().toJSON()).toEqualTypeOf<
                        JsonSchema<-1 | 4 | 12 | null>
                    >();

                    expect(schema.nullable().toJSON()).to.deep.equal({
                        type: ['number', 'null'],
                        allOf: [
                            {
                                if: {
                                    maximum: 5,
                                },
                                then: {
                                    type: ['integer', 'null'],
                                },
                                else: {
                                    minimum: 10,
                                },
                            },
                        ],
                    });
                    expect(schema.nullable().toJSON({ openApi30: true })).to.deep.equal({
                        type: 'number',
                        nullable: true,
                        anyOf: [
                            {
                                not: {
                                    maximum: 5,
                                },
                            },
                            {
                                type: 'integer',
                                nullable: true,
                            },
                        ],
                        allOf: [
                            {
                                anyOf: [
                                    {
                                        maximum: 5,
                                    },
                                    {
                                        minimum: 10,
                                    },
                                ],
                            },
                        ],
                    });
                });

                test('Not is nullable', () => {
                    const schema = numberSchema().not(numberSchema({ type: 'integer' }).nullable());

                    expectTypeOf<SchemaType<typeof schema>>().toEqualTypeOf<number>();

                    expect(schema.toJSON()).to.deep.equal({
                        type: 'number',
                        not: {
                            type: 'integer',
                        },
                    });
                    const validator = compile(schema.toJSON());
                    expect(validator(4.5)).to.equal(true);
                    expect(validator(12)).to.equal(false);
                    expect(validator(null)).to.equal(false);

                    expect(schema.toJSON({ openApi30: true })).to.deep.equal({
                        type: 'number',
                        not: {
                            type: 'integer',
                        },
                    });
                    const oaValidator = compile(schema.toJSON({ openApi30: true }));
                    expect(oaValidator(4.5)).to.equal(true);
                    expect(oaValidator(12)).to.equal(false);
                    expect(oaValidator(null)).to.equal(false);
                });
            });

            suite('Base is nullable', () => {
                suite('Subschemas are partially nullable', () => {
                    test('If is nullable', () => {
                        const schema = numberSchema<-1 | 4 | 7 | 12>()
                            .nullable()
                            .if(numberSchema<-1 | 4>().nullable().maximum(5), {
                                else: numberSchema<12>().minimum(10),
                            });

                        expectTypeOf<SchemaType<typeof schema>>().toEqualTypeOf<
                            -1 | 4 | 12 | null
                        >();

                        expect(schema.toJSON()).to.deep.equal({
                            type: ['number', 'null'],
                            if: {
                                maximum: 5,
                            },
                            else: {
                                type: 'number',
                                minimum: 10,
                            },
                        });
                        const validator = compile(schema.toJSON());
                        expect(validator(4.5)).to.equal(true);
                        expect(validator(7)).to.equal(false);
                        expect(validator(12)).to.equal(true);
                        expect(validator(null)).to.equal(true);

                        expect(schema.toJSON({ openApi30: true })).to.deep.equal({
                            type: 'number',
                            nullable: true,
                            anyOf: [
                                {
                                    maximum: 5,
                                },
                                {
                                    type: 'number',
                                    minimum: 10,
                                },
                            ],
                        });
                        const oaValidator = compile(schema.toJSON({ openApi30: true }));
                        expect(oaValidator(4.5)).to.equal(true);
                        expect(oaValidator(7)).to.equal(false);
                        expect(oaValidator(12)).to.equal(true);
                        expect(oaValidator(null)).to.equal(true);
                    });

                    test('Then is nullable', () => {
                        const schema = numberSchema<-1 | 4 | 7 | 12>()
                            .nullable()
                            .if(numberSchema<-1 | 4>().maximum(5), {
                                then: numberSchema<4>({
                                    type: 'integer',
                                }).nullable(),
                            });

                        expectTypeOf<SchemaType<typeof schema>>().toEqualTypeOf<
                            -1 | 4 | 7 | 12 | null
                        >();

                        expect(schema.toJSON()).to.deep.equal({
                            type: ['number', 'null'],
                            allOf: [
                                {
                                    if: {
                                        type: 'number',
                                        maximum: 5,
                                    },
                                    then: {
                                        type: ['integer', 'null'],
                                    },
                                },
                            ],
                        });
                        const validator = compile(schema.toJSON());
                        expect(validator(4)).to.equal(true);
                        expect(validator(4.5)).to.equal(false);
                        expect(validator(7)).to.equal(true);
                        expect(validator(null)).to.equal(true);

                        expect(schema.toJSON({ openApi30: true })).to.deep.equal({
                            type: 'number',
                            nullable: true,
                            anyOf: [
                                {
                                    not: {
                                        type: 'number',
                                        maximum: 5,
                                    },
                                },
                                {
                                    type: 'integer',
                                    nullable: true,
                                },
                            ],
                        });
                        const oaValidator = compile(schema.toJSON({ openApi30: true }));
                        expect(oaValidator(4)).to.equal(true);
                        expect(oaValidator(4.5)).to.equal(false);
                        expect(oaValidator(7)).to.equal(true);
                        expect(oaValidator(null)).to.equal(true);
                    });

                    test('Else is nullable', () => {
                        const schema = numberSchema<-1 | 4 | 7 | 12>()
                            .nullable()
                            .if(numberSchema<-1 | 4>().maximum(5), {
                                then: numberSchema({ type: 'integer' }),
                                else: numberSchema<12>().nullable().minimum(10),
                            });

                        expectTypeOf<SchemaType<typeof schema>>().toEqualTypeOf<
                            -1 | 4 | 12 | null
                        >();

                        expect(schema.toJSON()).to.deep.equal({
                            type: ['number', 'null'],
                            allOf: [
                                {
                                    if: {
                                        type: 'number',
                                        maximum: 5,
                                    },
                                    then: {
                                        type: 'integer',
                                    },
                                    else: {
                                        minimum: 10,
                                    },
                                },
                            ],
                        });
                        const validator = compile(schema.toJSON());
                        expect(validator(4)).to.equal(true);
                        expect(validator(4.5)).to.equal(false);
                        expect(validator(12)).to.equal(true);
                        expect(validator(null)).to.equal(true);

                        expect(schema.toJSON({ openApi30: true })).to.deep.equal({
                            type: 'number',
                            nullable: true,
                            anyOf: [
                                {
                                    not: {
                                        type: 'number',
                                        maximum: 5,
                                    },
                                },
                                {
                                    type: 'integer',
                                },
                            ],
                            allOf: [
                                {
                                    anyOf: [
                                        {
                                            type: 'number',
                                            maximum: 5,
                                        },
                                        {
                                            minimum: 10,
                                        },
                                    ],
                                },
                            ],
                        });
                        const oaValidator = compile(schema.toJSON({ openApi30: true }));
                        expect(oaValidator(4)).to.equal(true);
                        expect(oaValidator(4.5)).to.equal(false);
                        expect(oaValidator(12)).to.equal(true);
                        expect(oaValidator(null)).to.equal(true);
                    });
                });

                test('Subschemas are partially nullable and stricter', () => {
                    const schema = numberSchema<-1 | 4 | 7 | 12>().if(
                        numberSchema<-1 | 4>({
                            maximum: 5,
                            type: 'integer',
                        }).nullable(),
                        {
                            else: numberSchema<12>().minimum(10),
                        }
                    );

                    expectTypeOf<SchemaType<typeof schema>>().toEqualTypeOf<-1 | 4 | 12>();
                    expect(schema.toJSON()).to.deep.equal({
                        type: 'number',
                        if: {
                            type: 'integer',
                            maximum: 5,
                        },
                        else: {
                            minimum: 10,
                        },
                    });
                    const validator = compile(schema.toJSON(), {
                        strict: true,
                        strictTypes: false,
                    });
                    expect(validator(4)).to.equal(true);
                    expect(validator(3.5)).to.equal(false);
                    expect(validator(12.5)).to.equal(true);
                    expect(validator(null)).to.equal(false);

                    expect(schema.toJSON({ openApi30: true })).to.deep.equal({
                        type: 'number',
                        anyOf: [
                            {
                                type: 'integer',
                                maximum: 5,
                            },
                            {
                                minimum: 10,
                            },
                        ],
                    });
                    const oaValidator = compile(schema.toJSON({ openApi30: true }), {
                        strict: true,
                        strictTypes: false,
                    });
                    expect(oaValidator(4)).to.equal(true);
                    expect(oaValidator(3.5)).to.equal(false);
                    expect(oaValidator(12.5)).to.equal(true);
                    expect(oaValidator(null)).to.equal(false);

                    const nullable = schema.nullable();
                    expectTypeOf<SchemaType<typeof nullable>>().toEqualTypeOf<-1 | 4 | 12 | null>();

                    expect(nullable.toJSON()).to.deep.equal({
                        type: ['number', 'null'],
                        if: {
                            type: ['integer', 'null'],
                            maximum: 5,
                        },
                        else: {
                            type: 'number',
                            minimum: 10,
                        },
                    });
                    const nullableValidator = compile(nullable.toJSON(), {
                        strict: true,
                        strictTypes: false,
                    });
                    expect(nullableValidator(4)).to.equal(true);
                    expect(nullableValidator(3.5)).to.equal(false);
                    expect(nullableValidator(12.5)).to.equal(true);
                    expect(nullableValidator(null)).to.equal(true);

                    expect(nullable.toJSON({ openApi30: true })).to.deep.equal({
                        type: 'number',
                        nullable: true,
                        anyOf: [
                            {
                                type: 'integer',
                                nullable: true,
                                maximum: 5,
                            },
                            {
                                type: 'number',
                                minimum: 10,
                            },
                        ],
                    });
                    const nullableOaValidator = compile(nullable.toJSON({ openApi30: true }), {
                        strict: true,
                        strictTypes: false,
                    });
                    expect(nullableOaValidator(4)).to.equal(true);
                    expect(nullableOaValidator(3.5)).to.equal(false);
                    expect(nullableOaValidator(12.5)).to.equal(true);
                    expect(nullableOaValidator(null)).to.equal(true);
                });

                test('Subschemas are not nullable', () => {
                    const schema = numberSchema<-1 | 4 | 7 | 12>({
                        type: 'integer',
                    }).if(numberSchema<-1 | 4>({ type: 'integer' }).maximum(5), {
                        else: numberSchema<12>({ type: 'integer' }).minimum(10),
                    });

                    expectTypeOf<SchemaType<typeof schema>>().toEqualTypeOf<-1 | 4 | 12>();

                    const stillNotNullable = schema.nullable();
                    expectTypeOf<SchemaType<typeof stillNotNullable>>().toEqualTypeOf<
                        -1 | 4 | 12
                    >();

                    expect(schema.toJSON()).to.deep.equal(stillNotNullable.toJSON());
                    expect(schema.toJSON({ openApi30: true })).to.deep.equal(
                        stillNotNullable.toJSON({ openApi30: true })
                    );
                    expect(schema.toJSON()).to.deep.equal({
                        type: 'integer',
                        if: {
                            maximum: 5,
                        },
                        else: {
                            minimum: 10,
                        },
                    });

                    expect(schema.toJSON({ openApi30: true })).to.deep.equal({
                        type: 'integer',
                        anyOf: [
                            {
                                maximum: 5,
                            },
                            {
                                minimum: 10,
                            },
                        ],
                    });
                });

                test('Subschemas are deeply not nullable', () => {
                    const schema = numberSchema<-1 | 4 | 7 | 12>({
                        type: 'number',
                    })
                        .nullable()
                        .if(
                            numberSchema<-1 | 4>({ type: 'number' })
                                .nullable()
                                .maximum(5)
                                .if(
                                    numberSchema({
                                        type: 'integer',
                                    }).nullable(),
                                    {
                                        then: numberSchema({ multipleOf: 2 }),
                                    }
                                ),
                            {
                                else: numberSchema<12>({
                                    type: 'integer',
                                }).minimum(10),
                            }
                        );

                    expectTypeOf<SchemaType<typeof schema>>().toEqualTypeOf<-1 | 4 | 12>();

                    expect(schema.toJSON()).to.deep.equal({
                        type: 'number',
                        if: {
                            maximum: 5,
                            allOf: [
                                {
                                    if: {
                                        type: 'integer',
                                    },
                                    then: {
                                        multipleOf: 2,
                                    },
                                },
                            ],
                        },
                        else: {
                            type: 'integer',
                            minimum: 10,
                        },
                    });
                    const validator = compile(schema.toJSON(), {
                        strict: true,
                        strictTypes: false,
                    });
                    expect(validator(4)).to.equal(true);
                    expect(validator(3)).to.equal(false);
                    expect(validator(3.5)).to.equal(true);
                    expect(validator(11)).to.equal(true);
                    expect(validator(11.5)).to.equal(false);
                    expect(validator(null)).to.equal(false);

                    expect(schema.toJSON({ openApi30: true })).to.deep.equal({
                        type: 'number',
                        anyOf: [
                            {
                                maximum: 5,
                                anyOf: [
                                    {
                                        not: {
                                            type: 'integer',
                                        },
                                    },
                                    {
                                        multipleOf: 2,
                                    },
                                ],
                            },
                            {
                                type: 'integer',
                                minimum: 10,
                            },
                        ],
                    });
                    const oaValidator = compile(schema.toJSON({ openApi30: true }), {
                        strict: true,
                        strictTypes: false,
                    });
                    expect(oaValidator(4)).to.equal(true);
                    expect(oaValidator(3)).to.equal(false);
                    expect(oaValidator(3.5)).to.equal(true);
                    expect(oaValidator(11)).to.equal(true);
                    expect(oaValidator(11.5)).to.equal(false);
                    expect(oaValidator(null)).to.equal(false);
                });

                test('Not is nullable', () => {
                    const schema = numberSchema()
                        .nullable()
                        .not(numberSchema({ type: 'integer' }).nullable());

                    expectTypeOf<SchemaType<typeof schema>>().toEqualTypeOf<number>();

                    expect(schema.toJSON()).to.deep.equal({
                        type: 'number',
                        not: {
                            type: 'integer',
                        },
                    });
                    const validator = compile(schema.toJSON());
                    expect(validator(3.5)).to.equal(true);
                    expect(validator(11)).to.equal(false);
                    expect(validator(null)).to.equal(false);

                    expect(schema.toJSON({ openApi30: true })).to.deep.equal({
                        type: 'number',
                        not: {
                            type: 'integer',
                        },
                    });

                    const stillNotNullable = numberSchema()
                        .not(numberSchema({ type: 'integer' }).nullable())
                        .not(numberSchema({ type: 'integer' }))
                        .nullable();

                    expect(stillNotNullable.toJSON()).to.deep.equal({
                        type: 'number',
                        not: {
                            type: 'integer',
                        },
                        allOf: [
                            {
                                not: {
                                    type: 'integer',
                                },
                            },
                        ],
                    });
                    expectTypeOf<SchemaType<typeof stillNotNullable>>().toEqualTypeOf<number>();

                    const stillNotNullableValidator = compile(schema.toJSON(), {
                        strict: true,
                    });
                    expect(stillNotNullableValidator(3.5)).to.equal(true);
                    expect(stillNotNullableValidator(11)).to.equal(false);
                    expect(stillNotNullableValidator(null)).to.equal(false);
                });

                test('Not is not nullable', () => {
                    const schema = numberSchema()
                        .nullable()
                        .not(numberSchema({ type: 'integer' }));

                    expectTypeOf<SchemaType<typeof schema>>().toEqualTypeOf<number | null>();

                    expect(schema.toJSON()).to.deep.equal({
                        type: ['number', 'null'],
                        not: {
                            type: 'integer',
                        },
                    });
                    const validator = compile(schema.toJSON());
                    expect(validator(3.5)).to.equal(true);
                    expect(validator(11)).to.equal(false);
                    expect(validator(null)).to.equal(true);

                    expect(schema.toJSON({ openApi30: true })).to.deep.equal({
                        type: 'number',
                        nullable: true,
                        not: {
                            type: 'integer',
                        },
                    });
                    const oaValidator = compile(schema.toJSON({ openApi30: true }));
                    expect(oaValidator(3.5)).to.equal(true);
                    expect(oaValidator(11)).to.equal(false);
                    expect(oaValidator(null)).to.equal(true);
                });

                test('Not is deeply not nullable', () => {
                    const schema = numberSchema()
                        .nullable()
                        .not(
                            numberSchema({ type: 'integer' })
                                .nullable()
                                .not(numberSchema().nullable().minimum(5))
                        );

                    expectTypeOf<SchemaType<typeof schema>>().toEqualTypeOf<number | null>();

                    expect(schema.toJSON()).to.deep.equal({
                        type: ['number', 'null'],
                        not: {
                            type: 'integer',
                            not: {
                                minimum: 5,
                            },
                        },
                    });
                    const validator = compile(schema.toJSON(), {
                        strict: true,
                        strictTypes: false,
                    });
                    expect(validator(3.5)).to.equal(true);
                    expect(validator(4)).to.equal(false);
                    expect(validator(11)).to.equal(true);
                    expect(validator(null)).to.equal(true);

                    expect(schema.toJSON({ openApi30: true })).to.deep.equal({
                        type: 'number',
                        nullable: true,
                        not: {
                            type: 'integer',
                            not: {
                                minimum: 5,
                            },
                        },
                    });
                    const oaValidator = compile(schema.toJSON({ openApi30: true }), {
                        strict: true,
                        strictTypes: false,
                    });
                    expect(oaValidator(3.5)).to.equal(true);
                    expect(oaValidator(4)).to.equal(false);
                    expect(oaValidator(11)).to.equal(true);
                    expect(oaValidator(null)).to.equal(true);
                });
            });

            suite('Base is number', () => {
                test('If + Else are integer', () => {
                    const schema = numberSchema().if(numberSchema({ type: 'integer' }), {
                        else: numberSchema({ type: 'integer' }),
                    });

                    expect(schema.toJSON()).to.deep.equal({
                        type: 'integer',
                        if: {},
                        else: {},
                    });
                });

                test('Then + Else are integer', () => {
                    const schema = numberSchema().if(numberSchema().maximum(5), {
                        then: numberSchema({ type: 'integer' }),
                        else: numberSchema({ type: 'integer' }),
                    });

                    expect(schema.toJSON()).to.deep.equal({
                        type: 'integer',
                        allOf: [
                            {
                                if: { maximum: 5 },
                                then: {},
                                else: {},
                            },
                        ],
                    });
                });

                test('Only Else is integer', () => {
                    const schema = numberSchema().if(numberSchema().maximum(5), {
                        then: numberSchema().minimum(0),
                        else: numberSchema({ type: 'integer' }),
                    });

                    expect(schema.toJSON()).to.have.property('type', 'number');
                });

                test('Only some oneOf schemas are integer', () => {
                    const schema = numberSchema().oneOf([
                        numberSchema({ type: 'integer' }),
                        numberSchema().minimum(10),
                    ]);

                    expect(schema.toJSON()).to.have.property('type', 'number');
                });

                test('Base is integer', () => {
                    const schema = numberSchema()
                        .type('integer')
                        .if(numberSchema().maximum(5), {
                            then: numberSchema().minimum(0),
                            else: numberSchema().minimum(10),
                        });

                    expect(schema.toJSON()).to.deep.equal({
                        type: 'integer',
                        allOf: [
                            {
                                if: { maximum: 5 },
                                then: { minimum: 0 },
                                else: { minimum: 10 },
                            },
                        ],
                    });
                });
            });
        });
    });

    suite('~standard', () => {
        test('Calls toJSON under the hood', () => {
            const schema = numberSchema().exclusiveMinimum(13);
            expectTypeOf(schema).toExtend<StandardJSONSchemaV1<number>>();
            expectTypeOf(schema).not.toExtend<StandardJSONSchemaV1<boolean>>();
            expectTypeOf<StandardJSONSchemaV1.InferInput<typeof schema>>().toEqualTypeOf<number>();
            expectTypeOf<StandardJSONSchemaV1.InferOutput<typeof schema>>().toEqualTypeOf<number>();
            const merged = mergeSchema().anyOf([
                schema,
                stringSchema().contains('foo').endsWith('bar'),
            ]);
            expectTypeOf<StandardJSONSchemaV1.InferInput<typeof merged>>().toEqualTypeOf<
                SchemaType<typeof merged>
            >();
            expectTypeOf<StandardJSONSchemaV1.InferInput<typeof merged>>().toEqualTypeOf<
                number | (`${string}bar` & `${string}foo${string}`)
            >();
            expect(schema['~standard']).to.not.have.property('types');
            expect(merged['~standard']).to.not.have.property('types');

            expect(schema['~standard'].jsonSchema.input()).to.deep.equal(
                schema['~standard'].jsonSchema.output()
            );
            expect(schema['~standard'].jsonSchema.input({ target: 'draft-2020-12' })).to.deep.equal(
                schema.toJSON()
            );
            expect(schema['~standard'].jsonSchema.input({ target: 'openapi-3.0' })).to.deep.equal(
                schema.toJSON({ openApi30: true })
            );
            expect(schema['~standard'].jsonSchema.input({ target: 'draft-07' })).to.deep.equal(
                schema.toJSON()
            );
            expect(schema['~standard']).to.include({ version: 1, vendor: 'juniper' });
            const options = { id: 'https://example.com/count', schema: true };
            expect(schema['~standard'].jsonSchema.input(undefined, options)).to.deep.equal(
                schema.toJSON(options)
            );
            expect(
                schema['~standard'].jsonSchema.input({ target: 'draft-2020-12' }, options)
            ).to.deep.equal(schema.toJSON(options));
            expect(() => schema['~standard'].jsonSchema.input({ target: 'draft-04' })).to.throw(
                Error,
                'JSON Schema target: "draft-04" not supported'
            );
        });
    });

    suite('if', () => {
        test('Multiple conditions', () => {
            const schema = numberSchema()
                .if(numberSchema().maximum(5), {
                    then: numberSchema().minimum(0),
                    else: numberSchema().minimum(10),
                })
                .if(numberSchema({ type: 'integer' }), {
                    else: numberSchema().multipleOf(4.4),
                });

            expect(schema.toJSON()).to.deep.equal({
                type: 'number',
                allOf: [
                    {
                        if: { maximum: 5 },
                        then: { minimum: 0 },
                        else: { minimum: 10 },
                    },
                    {
                        if: { type: 'integer' },
                        else: { multipleOf: 4.4 },
                    },
                ],
            });
            expect(schema.toJSON({ openApi30: true })).to.deep.equal({
                type: 'number',
                anyOf: [{ not: { maximum: 5 } }, { minimum: 0 }],
                allOf: [
                    {
                        anyOf: [{ maximum: 5 }, { minimum: 10 }],
                    },
                    {
                        anyOf: [{ type: 'integer' }, { multipleOf: 4.4 }],
                    },
                ],
            });
        });
    });

    test('Deeply nested compositions serialize in one pass over their branches', () => {
        // Twice the work at each level would never finish
        let schema = numberSchema().nullable();
        for (let level = 0; level < 40; level++) {
            schema = numberSchema()
                .nullable()
                .oneOf([schema])
                .if(numberSchema().nullable(), { then: numberSchema().nullable() });
        }

        expect(schema.toJSON().type).to.deep.equal(['number', 'null']);
    });

    test('Later changes to the values a schema was given do not change it', () => {
        const value = { a: [1] };
        const values = ['x', value];
        const limit = { value: 1, exclusive: true };
        const schemas = [
            mergeSchema({ default: value }),
            mergeSchema().default(value),
            mergeSchema().example(value),
            mergeSchema().examples([value]),
            mergeSchema().metadata('x-a', value),
            mergeSchema().metadata({ 'x-a': value }),
            enumSchema({ enum: values }),
            enumSchema().enum(value),
            enumSchema().enums(values),
            numberSchema({ minimum: limit, maximum: limit }),
            numberSchema().minimum(limit).maximum(limit),
        ];
        const before = JSON.stringify(schemas);

        value.a.push(2);
        values.push('y');
        limit.value = Number.NaN;
        limit.exclusive = false;

        expect(JSON.stringify(schemas)).to.equal(before);
    });

    suite('OpenAPI 3.0 never accepts less when it drops a keyword', () => {
        const openApi30 = { openApi30: true } as const;
        // Each accepts more in OpenAPI 3.0
        const vendor = objectSchema().patternProperties('^x-', numberSchema());
        const point = tupleSchema().prefixItem(numberSchema()).prefixItem(stringSchema());

        test('not', () => {
            expect(objectSchema().not(vendor).toJSON(openApi30)).to.deep.equal({ type: 'object' });
            expect(
                stringSchema().not(stringSchema().contentEncoding('base64')).toJSON(openApi30)
            ).to.deep.equal({ type: 'string' });
            expect(
                objectSchema()
                    .not(objectSchema().unevaluatedProperties(false))
                    .not(objectSchema().minProperties(3))
                    .toJSON(openApi30)
            ).to.deep.equal({ type: 'object', not: { minProperties: 3 } });
            expect(mergeSchema().not(point).toJSON(openApi30)).to.deep.equal({});
            // The inner `not` is left out, so accepts more
            expect(objectSchema().not(objectSchema().not(vendor)).toJSON(openApi30)).to.deep.equal({
                type: 'object',
            });
        });

        test('not, of a schema with a wider one inside', () => {
            const recursive = defineRecursive<object>('Node', self =>
                objectSchema({ properties: { self, extra: vendor } })
            );
            const wider = [
                objectSchema({ properties: { vendor } }),
                objectSchema({ additionalProperties: vendor }),
                objectSchema({ properties: { a: stringSchema() } }).dependentSchemas('a', vendor),
                mergeSchema().anyOf([vendor.define('Vendor')]),
                mergeSchema().allOf(arraySchema(vendor)),
                mergeSchema().oneOf([vendor]),
                objectSchema().if(objectSchema().minProperties(1), { then: vendor }),
                recursive,
            ];

            for (const schema of wider) {
                expect(mergeSchema().not(schema).toJSON(openApi30)).to.deep.equal({});
            }
        });

        test('not, of a schema OpenAPI 3.0 can write exactly', () => {
            const item = numberSchema();
            const exact = [
                objectSchema({ properties: { a: item }, additionalProperties: item }),
                tupleSchema().prefixItem(item).prefixItem(item),
                arraySchema(item).prefixItem(item),
                item.if(item.minimum(1), { then: item.maximum(9) }),
                defineRecursive<object>('Node', self => objectSchema({ properties: { self } })),
            ];

            for (const schema of exact) {
                expect(mergeSchema().not(schema).toJSON(openApi30)).to.deep.equal({
                    not: schema.toJSON(openApi30),
                });
            }
        });

        test('if', () => {
            const admins = arraySchema().contains(stringSchema().startsWith('admin'));
            const schema = arraySchema().if(admins, {
                then: arraySchema().minItems(2),
                else: arraySchema().maxItems(5),
            });

            expect(schema.toJSON(openApi30)).to.deep.equal({
                type: 'array',
                items: {},
                anyOf: [{ minItems: 1 }, { maxItems: 5 }],
            });
            expect(
                arraySchema()
                    .if(admins, { then: arraySchema().minItems(2) })
                    .toJSON(openApi30)
            ).to.deep.equal({ type: 'array', items: {} });
        });

        test('oneOf', () => {
            const pair = tupleSchema().prefixItem(stringSchema()).prefixItem(numberSchema());

            expect(
                mergeSchema()
                    .anyOf([arraySchema(), nullSchema()])
                    .oneOf([point, pair])
                    .oneOf([arraySchema(), nullSchema()])
                    .toJSON(openApi30)
            ).to.deep.equal({
                anyOf: [{ type: 'array', items: {} }, { enum: [null] }],
                allOf: [{ anyOf: [point.toJSON(openApi30), pair.toJSON(openApi30)] }],
                oneOf: [{ type: 'array', items: {} }, { enum: [null] }],
            });
        });

        test('oneOf of branches that never overlap', () => {
            const named = objectSchema({
                properties: { kind: enumSchema({ enum: ['named'] as const }) },
                required: ['kind'],
            });
            const open = vendor
                .properties({ kind: enumSchema({ enum: ['open'] as const }) })
                .required(['kind']);

            expect(
                mergeSchema()
                    .oneOf([point, numberSchema({ type: 'integer' })])
                    .toJSON(openApi30)
            ).to.have.property('oneOf');
            expect(
                objectSchema().oneOf([named, open], { discriminator: 'kind' }).toJSON(openApi30)
            ).to.have.property('oneOf');
            expect(
                mergeSchema()
                    .oneOf([point, enumSchema({ enum: [1] })])
                    .toJSON(openApi30)
            ).to.have.property('anyOf');
        });
    });

    suite('Keywords merged into an existing allOf', () => {
        test('Are kept out of an OpenAPI 3.0 reference, which ignores them', () => {
            const id = stringSchema().define('Id');
            const schema = stringSchema()
                .allOf(id)
                .startsWith('a')
                .endsWith('b')
                .if(stringSchema().contains('c'), {
                    then: stringSchema().minLength(5),
                    else: stringSchema().minLength(3),
                });

            expect(schema.toJSON({ openApi30: true })).to.deep.equal({
                type: 'string',
                pattern: '^a',
                allOf: [
                    { $ref: '#/components/schemas/Id' },
                    { anyOf: [{ pattern: 'c' }, { minLength: 3 }], pattern: 'b$' },
                ],
                anyOf: [{ not: { pattern: 'c' } }, { minLength: 5 }],
            });
            expect(schema.toJSON().allOf).to.deep.equal([
                {
                    $ref: '#/$defs/Id',
                    if: { pattern: 'c' },
                    then: { minLength: 5 },
                    else: { minLength: 3 },
                    pattern: 'b$',
                },
            ]);
        });

        test('Are kept away from unevaluatedProperties, which would count what they evaluate', () => {
            const closed = objectSchema({
                properties: { a: stringSchema() },
                unevaluatedProperties: false,
            });
            const schema = objectSchema()
                .allOf(closed)
                .if(objectSchema({ properties: { b: stringSchema() } }), {
                    then: objectSchema({ properties: { a: stringSchema().minLength(1) } }),
                });

            const json = schema.toJSON();
            expect(json.allOf).to.deep.equal([
                { properties: { a: { type: 'string' } }, unevaluatedProperties: false },
                {
                    if: { properties: { b: { type: 'string' } } },
                    then: { properties: { a: { type: 'string', minLength: 1 } } },
                },
            ]);
            const validate = compile(json);
            expect(validate({ a: 'x' })).to.equal(true);
            expect(validate({ b: 'x' })).to.equal(false);
        });
    });

    suite('not', () => {
        test('success', () => {
            const schema = numberSchema()
                .not(numberSchema({ minimum: 1 }).not(numberSchema({ maximum: 12 })))
                .not(numberSchema({ maximum: 10 }))
                .toJSON();

            expect(schema).to.deep.equal({
                type: 'number',
                allOf: [
                    {
                        not: {
                            maximum: 10,
                        },
                    },
                ],
                not: {
                    minimum: 1,
                    not: {
                        maximum: 12,
                    },
                },
            });
            const validator = compile(schema);
            expectTypeOf<SchemaType<typeof schema>>().toEqualTypeOf<number>();
            expect(validator(11)).to.equal(true);
            expect(validator(13)).to.equal(false);
            expect(validator(9)).to.equal(false);
        });
    });

    suite('not null', () => {
        test('removes null', () => {
            const schema = stringSchema().nullable().not(nullSchema());

            expectTypeOf<SchemaType<typeof schema>>().toEqualTypeOf<string>();
            expect(schema.toJSON()).to.deep.equal({ type: 'string' });
        });

        test('rejects null', () => {
            const validator = compile(stringSchema().nullable().not(nullSchema()).toJSON());

            expect(validator('abc')).to.equal(true);
            expect(validator(null)).to.equal(false);
        });

        test('OpenAPI 3.0', () => {
            const schema = numberSchema().nullable().not(nullSchema());

            expect(schema.toJSON({ openApi30: true })).to.deep.equal({ type: 'number' });
        });

        test('nullable is a no-op afterwards', () => {
            const schema = stringSchema().nullable().not(nullSchema()).nullable();

            expectTypeOf<SchemaType<typeof schema>>().toEqualTypeOf<string>();
            expect(schema.toJSON()).to.deep.equal({ type: 'string' });
        });

        test('every nullable schema', () => {
            const number = numberSchema().nullable().not(nullSchema());
            const object = objectSchema({ properties: { a: stringSchema() }, required: ['a'] })
                .nullable()
                .not(nullSchema());
            const array = arraySchema(stringSchema()).nullable().not(nullSchema());
            const tuple = tupleSchema().prefixItem(stringSchema()).nullable().not(nullSchema());

            expectTypeOf<SchemaType<typeof number>>().toEqualTypeOf<number>();
            expectTypeOf<SchemaType<typeof object>>().toEqualTypeOf<{ a: string }>();
            expectTypeOf<SchemaType<typeof array>>().toEqualTypeOf<string[]>();
            expectTypeOf<SchemaType<typeof tuple>>().toEqualTypeOf<[string]>();
            expect(
                [number, object, array, tuple].map(schema => schema.toJSON().type)
            ).to.deep.equal(['number', 'object', 'array', 'array']);
        });

        test('merge schema', () => {
            const schema = mergeSchema().anyOf([stringSchema(), nullSchema()]).not(nullSchema());

            expectTypeOf<SchemaType<typeof schema>>().toEqualTypeOf<string>();
            expect(schema.toJSON()).to.deep.equal({
                anyOf: [{ type: 'string' }, { type: 'null' }],
                not: { type: 'null' },
            });
        });

        test('defined schema', () => {
            const defined = stringSchema().define('Name');
            const schema = objectSchema({
                properties: { name: defined.nullable().not(nullSchema()) },
            });

            expectTypeOf<SchemaType<typeof schema>>().toEqualTypeOf<{ name?: string }>();
            expect(schema.toJSON()).to.deep.equal({
                type: 'object',
                properties: { name: { $ref: '#/$defs/Name' } },
                $defs: { Name: { type: 'string' } },
            });
        });

        test('in a composition', () => {
            const schema = stringSchema()
                .nullable()
                .allOf(stringSchema().nullable().not(nullSchema()));

            expectTypeOf<SchemaType<typeof schema>>().toEqualTypeOf<string>();
            expect(compile(schema.toJSON())(null)).to.equal(false);
        });

        test('only on nullable schemas', () => {
            // @ts-expect-error
            stringSchema().not(nullSchema());
        });
    });

    suite('nullable', () => {
        test('success', () => {
            const schema = numberSchema().nullable().toJSON();

            expectTypeOf<SchemaType<typeof schema>>().toEqualTypeOf<number | null>();
            expect(schema).to.deep.equal({
                type: ['number', 'null'],
            });
        });
    });

    suite('ref', () => {
        test('success', () => {
            const schema = numberSchema().ref('/path/to/ref').toJSON();

            expectTypeOf<SchemaType<typeof schema>>().toEqualTypeOf<number>();
            expect(schema).to.deep.equal({
                $ref: '/path/to/ref',
            });
        });

        test('Only made nullable, null is a branch beside the reference', () => {
            const schema = numberSchema().ref('/path/to/ref').nullable().description('Count');

            expect(schema.toJSON()).to.deep.equal({
                description: 'Count',
                anyOf: [{ $ref: '/path/to/ref' }, { type: 'null' }],
            });
            expect(schema.toJSON({ openApi30: true })).to.deep.equal({
                description: 'Count',
                anyOf: [{ $ref: '/path/to/ref' }, { enum: [null] }],
            });
        });

        suite('Handles inconsistencies', () => {
            test('Applies default values', () => {
                const schema = numberSchema()
                    .type('integer')
                    .nullable()
                    .exclusiveMinimum(3)
                    .ref('/path/to/ref')
                    .maximum(10)
                    .minimum(5)
                    .type('number');

                expectTypeOf<SchemaType<typeof schema>>().toEqualTypeOf<number | null>();
                expect(schema.toJSON()).to.deep.equal({
                    $ref: '/path/to/ref',
                    type: ['number', 'null'],
                    minimum: 5,
                    maximum: 10,
                });

                expect(schema.toJSON({ openApi30: true })).to.deep.equal({
                    $ref: '/path/to/ref',
                    type: 'number',
                    maximum: 10,
                    exclusiveMinimum: false,
                    minimum: 5,
                });

                expect(
                    numberSchema()
                        .readOnly(true)
                        .writeOnly(true)
                        .ref('/first/path')
                        .writeOnly(false)
                        .ref('/second/path')
                        .readOnly(false)
                        .toJSON()
                ).to.deep.equal({
                    $ref: '/second/path',
                    readOnly: false,
                });

                expect(
                    numberSchema().title('A').ref('/path/to/ref').title('B').toJSON()
                ).to.deep.equal({ title: 'B', $ref: '/path/to/ref' });

                expect(
                    numberSchema()
                        .deprecated(true)
                        .writeOnly(true)
                        .ref('/path/to/ref')
                        .deprecated(false)
                        .writeOnly(false)
                        .toJSON()
                ).to.deep.equal({
                    $ref: '/path/to/ref',
                    deprecated: false,
                    writeOnly: false,
                });
            });

            test('Fails when a constraint is dropped, which nothing beside a $ref can undo', () => {
                const user = objectSchema({
                    properties: { name: stringSchema() },
                    required: ['name'],
                }).ref('#/user');

                expect(() => user.partial().toJSON()).to.throw(
                    'Cannot drop "required" from the schema at "#/user": keywords beside a $ref only add to it. Drop it before calling ref(), or reference a schema without it.'
                );
                expect(() => user.omit(['name']).toJSON()).to.throw('"properties", "required"');
            });

            test('Fails when anything JSON Schema has no empty value for is cleared', () => {
                const text = stringSchema({ title: 'A', description: 'B', default: 'C' });
                const format = stringSchema({ format: 'uuid', maxLength: 3 });
                const object = objectSchema({ maxProperties: 3 }).ref('#/a');
                const array = arraySchema({ maxItems: 3 }).ref('#/a');

                for (const [schema, keywords] of [
                    [
                        text.ref('#/a').title(null).description(null).default(),
                        '"title", "default", "description"',
                    ],
                    [
                        format.ref('#/a').format(null).maxLength(Number.POSITIVE_INFINITY),
                        '"format", "maxLength"',
                    ],
                    [object.maxProperties(Number.POSITIVE_INFINITY), '"maxProperties"'],
                    [array.maxItems(Number.POSITIVE_INFINITY), '"maxItems"'],
                ] as const) {
                    expect(() => schema.toJSON()).to.throw(`Cannot drop ${keywords} from`);
                }
            });

            test('No longer nullable', () => {
                const schema = stringSchema().nullable().ref('#/name').not(nullSchema());

                expect(schema.toJSON()).to.deep.equal({ $ref: '#/name', type: 'string' });
                expect(schema.toJSON({ openApi30: true })).to.deep.equal({
                    $ref: '#/name',
                    nullable: false,
                });
            });

            test('Compares null values', () => {
                const schema = objectSchema().nullable().default(null).ref('/path/to/ref');

                expect(schema.toJSON()).to.deep.equal({ $ref: '/path/to/ref' });
                expect(schema.default({}).toJSON()).to.deep.equal({
                    $ref: '/path/to/ref',
                    default: {},
                });
            });

            test('Does not optimize integer', () => {
                expect(
                    numberSchema()
                        .multipleOf(3.5)
                        .multipleOf(1.2)
                        .anyOf([
                            numberSchema({ type: 'number' }).minimum(0),
                            numberSchema({ type: 'integer' }),
                        ])
                        .ref('/path/to/base')
                        .if(
                            numberSchema({
                                type: 'integer',
                                multipleOf: 5,
                            }).nullable(),
                            {
                                else: numberSchema({ multipleOf: 6 })
                                    .ref('/path/to/else')
                                    .type('integer'),
                            }
                        )
                        .toJSON()
                ).to.deep.equal({
                    $ref: '/path/to/base',
                    if: {
                        multipleOf: 5,
                        type: 'integer',
                    },
                    else: {
                        $ref: '/path/to/else',
                        type: 'integer',
                    },
                });
            });

            test('Overrides type', () => {
                const schema = numberSchema().ref('/path/to/base').nullable().type('integer');

                expect(schema.toJSON()).to.deep.equal({
                    $ref: '/path/to/base',
                    type: ['integer', 'null'],
                });

                expect(schema.toJSON({ openApi30: true })).to.deep.equal({
                    $ref: '/path/to/base',
                    type: 'integer',
                    nullable: true,
                });

                expect(
                    numberSchema({ type: 'integer' })
                        .ref('/path/to/base')
                        .nullable()
                        .type('number')
                        .toJSON()
                ).to.deep.equal({
                    $ref: '/path/to/base',
                    type: ['number', 'null'],
                });
            });

            test('Only replaces nullable when necessary', () => {
                const refThenNull = numberSchema().allOf(
                    numberSchema().ref('/path/to/allOf').nullable()
                );

                expect(refThenNull.toJSON()).to.deep.equal({
                    type: 'number',
                    allOf: [
                        {
                            $ref: '/path/to/allOf',
                        },
                    ],
                });

                expect(refThenNull.toJSON({ openApi30: true })).to.deep.equal({
                    type: 'number',
                    allOf: [
                        {
                            $ref: '/path/to/allOf',
                        },
                    ],
                });

                const nullableRefThenNull = refThenNull.nullable();

                expect(nullableRefThenNull.toJSON()).to.deep.equal({
                    type: ['number', 'null'],
                    allOf: [
                        {
                            anyOf: [{ $ref: '/path/to/allOf' }, { type: 'null' }],
                        },
                    ],
                });

                expect(nullableRefThenNull.toJSON({ openApi30: true })).to.deep.equal({
                    type: 'number',
                    nullable: true,
                    allOf: [
                        {
                            anyOf: [{ $ref: '/path/to/allOf' }, { enum: [null] }],
                        },
                    ],
                });

                const nullThenRef = numberSchema().allOf(
                    numberSchema().nullable().ref('/path/to/allOf')
                );

                expect(nullThenRef.toJSON()).to.deep.equal({
                    type: 'number',
                    allOf: [
                        {
                            $ref: '/path/to/allOf',
                        },
                    ],
                });
                expect(nullThenRef.toJSON({ openApi30: true })).to.deep.equal({
                    type: 'number',
                    allOf: [
                        {
                            $ref: '/path/to/allOf',
                        },
                    ],
                });

                const nullableNullThenRef = nullThenRef.nullable();

                expect(nullableNullThenRef.toJSON()).to.deep.equal({
                    type: ['number', 'null'],
                    allOf: [
                        {
                            $ref: '/path/to/allOf',
                        },
                    ],
                });
                expect(nullableNullThenRef.toJSON({ openApi30: true })).to.deep.equal({
                    type: 'number',
                    nullable: true,
                    allOf: [
                        {
                            $ref: '/path/to/allOf',
                        },
                    ],
                });
            });

            test('Handles integer + number', () => {
                const integerToNumber = numberSchema()
                    .allOf(
                        numberSchema({ type: 'integer' })
                            .ref('/path/to/allOf')
                            .nullable()
                            .type('number')
                    )
                    .nullable();

                expect(integerToNumber.toJSON()).to.deep.equal({
                    type: ['number', 'null'],
                    allOf: [
                        {
                            $ref: '/path/to/allOf',
                            type: ['number', 'null'],
                        },
                    ],
                });

                expect(integerToNumber.toJSON({ openApi30: true })).to.deep.equal({
                    type: 'number',
                    nullable: true,
                    allOf: [
                        {
                            $ref: '/path/to/allOf',
                            type: 'number',
                            nullable: true,
                        },
                    ],
                });

                const integerToNumberInsideInteger = integerToNumber.type('integer');

                expect(integerToNumberInsideInteger.toJSON()).to.deep.equal({
                    type: ['integer', 'null'],
                    allOf: [
                        {
                            anyOf: [{ $ref: '/path/to/allOf' }, { type: 'null' }],
                        },
                    ],
                });

                expect(integerToNumberInsideInteger.toJSON({ openApi30: true })).to.deep.equal({
                    type: 'integer',
                    nullable: true,
                    allOf: [
                        {
                            anyOf: [{ $ref: '/path/to/allOf' }, { enum: [null] }],
                        },
                    ],
                });
            });

            test('Integer to number', () => {
                const integerToNumber = numberSchema({ type: 'integer' })
                    .nullable()
                    .ref('/path/to/base')
                    .type('number');

                expect(integerToNumber.toJSON()).to.deep.equal({
                    $ref: '/path/to/base',
                    type: ['number', 'null'],
                });

                expect(integerToNumber.toJSON({ openApi30: true })).to.deep.equal({
                    $ref: '/path/to/base',
                    type: 'number',
                });

                const inComposite = numberSchema()
                    .ref('/path/to/base')
                    .if(numberSchema({ type: 'integer' }).nullable(), {
                        else: numberSchema({ type: 'integer' }).ref('/path/to/else').type('number'),
                    });

                expect(inComposite.toJSON()).to.deep.equal({
                    $ref: '/path/to/base',
                    if: {
                        type: 'integer',
                    },
                    else: {
                        $ref: '/path/to/else',
                        type: 'number',
                    },
                });

                expect(inComposite.toJSON({ openApi30: true })).to.deep.equal({
                    $ref: '/path/to/base',
                    anyOf: [
                        { type: 'integer' },
                        {
                            $ref: '/path/to/else',
                            type: 'number',
                        },
                    ],
                });
            });

            test('Strict schemas', () => {
                const schema = numberSchema().allOf(
                    numberSchema({ type: 'integer' }).ref('/path/to/first').type('number')
                );

                expect(schema.toJSON()).to.deep.equal({
                    type: 'number',
                    allOf: [
                        {
                            $ref: '/path/to/first',
                            type: 'number',
                        },
                    ],
                });

                const stillNumber = numberSchema().allOf(schema.ref('/path/to/second'));

                expect(stillNumber.toJSON()).to.deep.equal({
                    type: 'number',
                    allOf: [
                        {
                            $ref: '/path/to/second',
                        },
                    ],
                });

                const integer = stillNumber.type('integer');

                expect(integer.toJSON()).to.deep.equal({
                    type: 'integer',
                    allOf: [
                        {
                            $ref: '/path/to/second',
                        },
                    ],
                });

                const baseWasNumber = numberSchema()
                    .allOf(
                        numberSchema()
                            .allOf(numberSchema().ref('/path/to/first'))
                            .ref('/path/to/second')
                    )
                    .type('integer');

                expect(baseWasNumber.toJSON()).to.deep.equal({
                    type: 'integer',
                    allOf: [
                        {
                            $ref: '/path/to/second',
                        },
                    ],
                });
            });
        });
    });

    suite('Invalid types', () => {
        test('Reserved metadata keywords', () => {
            const schema = numberSchema();

            expect(() => {
                schema.metadata(
                    // @ts-expect-error
                    'if',
                    {}
                );
            }).to.throw('Illegal use of reserved word: "if" is a JSON Schema keyword');

            expect(() => {
                schema.metadata(
                    // @ts-expect-error
                    { properties: 123 }
                );
            }).to.throw('Illegal use of reserved word: "properties" is a JSON Schema keyword');
        });

        test('Every keyword that changes validation is reserved', () => {
            const schema = arraySchema();

            expect(() => {
                schema.metadata(
                    // @ts-expect-error
                    'contains',
                    { const: 1 }
                );
            }).to.throw('Illegal use of reserved word: "contains" is a JSON Schema keyword');

            for (const keyword of [
                '$ref',
                '$dynamicRef',
                'additionalProperties',
                'propertyNames',
                'unevaluatedItems',
                'minContains',
                'discriminator',
                'dependencies',
            ]) {
                expect(() =>
                    // @ts-expect-error -- A computed key is typed `string`, which includes every keyword
                    schema.metadata({ [keyword]: false })
                ).to.throw(`Illegal use of reserved word: "${keyword}"`);
            }
        });

        test('$comment is allowed', () => {
            expect(numberSchema().metadata('$comment', 'For authors').toJSON()).to.deep.equal({
                type: 'number',
                $comment: 'For authors',
            });
        });
    });
});
