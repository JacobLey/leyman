import type { SchemaType } from 'juniper';
import { expectTypeOf } from 'expect-type';
import { expect } from '@leyman/expect';
import {
    ArraySchema,
    arraySchema,
    mergeSchema,
    neverSchema,
    numberSchema,
    stringSchema,
    tupleSchema,
} from 'juniper';
import { suite, test } from 'mocha-chain';
import { compile } from '#test/ajv.js';

suite('ArraySchema', () => {
    suite('keywords', () => {
        suite('options', () => {
            test('success', () => {
                const schema = arraySchema({
                    minItems: 4,
                    maxItems: 10,
                    minContains: 2,
                    maxContains: 5,
                    uniqueItems: true,
                }).toJSON();

                expect(schema).to.deep.equal({
                    type: 'array',
                    minItems: 4,
                    maxItems: 10,
                    uniqueItems: true,
                });
                expectTypeOf<SchemaType<typeof schema>>().toEqualTypeOf<unknown[]>();
            });

            suite('With items', () => {
                test('With options', () => {
                    const schema = arraySchema({
                        items: stringSchema().contains('el').default('hello'),
                        description: '<description>',
                    });
                    expectTypeOf<SchemaType<typeof schema>>().toEqualTypeOf<
                        `${string}el${string}`[]
                    >();
                    expectTypeOf<Parameters<(typeof schema)['items']>[0]>().toExtend<{
                        error: 'Error: items is already set.';
                    }>();

                    expect(schema.toJSON()).to.deep.equal({
                        type: 'array',
                        description: '<description>',
                        items: {
                            type: 'string',
                            pattern: 'el',
                            default: 'hello',
                        },
                    });
                    expect(schema.toJSON({ openApi30: true })).to.deep.equal({
                        type: 'array',
                        description: '<description>',
                        items: {
                            type: 'string',
                            pattern: 'el',
                            default: 'hello',
                        },
                    });
                });

                test('Only a tuple schema', () => {
                    const point = tupleSchema()
                        .prefixItem(numberSchema())
                        .prefixItem(stringSchema());
                    const schema = arraySchema(point);

                    expectTypeOf<SchemaType<typeof schema>>().toEqualTypeOf<[number, string][]>();
                    expectTypeOf(schema).toEqualTypeOf(arraySchema({ items: point }));
                    const constructed = new ArraySchema(point);
                    expectTypeOf<SchemaType<typeof constructed>>().toEqualTypeOf<
                        [number, string][]
                    >();
                    expect(constructed.toJSON()).to.deep.equal(schema.toJSON());
                    expectTypeOf<SchemaType<ReturnType<typeof schema.nullable>>>().toEqualTypeOf<
                        [number, string][] | null
                    >();
                    expect(schema.nullable().toJSON()).to.deep.equal({
                        type: ['array', 'null'],
                        items: point.toJSON(),
                    });
                });

                test('Only schema', () => {
                    const schema = arraySchema(
                        arraySchema(stringSchema().contains('el').default('hello'))
                    );
                    expectTypeOf<SchemaType<typeof schema>>().toEqualTypeOf<
                        `${string}el${string}`[][]
                    >();
                    expectTypeOf<Parameters<(typeof schema)['items']>[0]>().toExtend<{
                        error: 'Error: items is already set.';
                    }>();

                    expect(schema.toJSON()).to.deep.equal({
                        type: 'array',
                        items: {
                            type: 'array',
                            items: {
                                type: 'string',
                                pattern: 'el',
                                default: 'hello',
                            },
                        },
                    });
                    expect(schema.toJSON({ openApi30: true })).to.deep.equal({
                        type: 'array',
                        items: {
                            type: 'array',
                            items: {
                                type: 'string',
                                pattern: 'el',
                                default: 'hello',
                            },
                        },
                    });
                });
            });
        });

        test('methods', () => {
            const schema = arraySchema()
                .minItems(2)
                .maxItems(10)
                .minContains(1)
                .maxContains(3)
                .items(arraySchema(stringSchema().startsWith('a')))
                .uniqueItems(true)
                .prefixItem(stringSchema().endsWith('c'))
                .prefixItem(stringSchema().endsWith('d'))
                .prependPrefixItem(arraySchema(stringSchema().endsWith('b')))
                .contains(arraySchema(stringSchema().startsWith('ab')));

            expectTypeOf<Parameters<(typeof schema)['contains']>[0]>().toExtend<{
                error: 'Error: contains is already set.';
            }>();
            expectTypeOf<Parameters<(typeof schema)['items']>[0]>().toExtend<{
                error: 'Error: items is already set.';
            }>();

            expectTypeOf<SchemaType<typeof schema>>().toEqualTypeOf<
                [`${string}b`[], `${string}c`, `${string}d`?, ...`a${string}`[][]]
            >();

            expect(schema.toJSON()).to.deep.equal({
                type: 'array',
                uniqueItems: true,
                maxContains: 3,
                maxItems: 10,
                minItems: 2,
                items: {
                    type: 'array',
                    items: {
                        type: 'string',
                        pattern: '^a',
                    },
                },
                contains: {
                    type: 'array',
                    items: {
                        pattern: '^ab',
                        type: 'string',
                    },
                },
                prefixItems: [
                    {
                        type: 'array',
                        items: {
                            type: 'string',
                            pattern: 'b$',
                        },
                    },
                    {
                        type: 'string',
                        pattern: 'c$',
                    },
                    {
                        type: 'string',
                        pattern: 'd$',
                    },
                ],
            });

            const validator = compile(schema.toJSON(), {
                strict: true,
                strictTuples: false,
            });
            expect(validator([['xb'], 'xc', 'xd', ['abc'], ['abbc']])).to.equal(true);
            // Not unique
            expect(validator([['xb'], 'xc', 'xd', ['abc'], ['abc']])).to.equal(false);
            // Contains < 2
            expect(validator([['xb'], 'xc', 'xd', ['ac']])).to.equal(false);
            // Contains > 3
            expect(validator([['ab'], 'xc', 'xd', ['abc'], ['abbc'], ['abbbc']])).to.equal(false);
            // Prefix items
            expect(validator([['ab'], 'xd', 'xc', ['abc']])).to.equal(false);
            expect(validator([['ab'], 'xc'])).to.equal(true);
            // Min Items < 2
            expect(validator([['ab']])).to.equal(false);

            expect(schema.toJSON({ openApi30: true })).to.deep.equal({
                type: 'array',
                uniqueItems: true,
                maxItems: 10,
                minItems: 2,
                items: {
                    anyOf: [
                        {
                            type: 'array',
                            items: {
                                pattern: '^a',
                                type: 'string',
                            },
                        },
                        {
                            type: 'array',
                            items: {
                                type: 'string',
                                pattern: 'b$',
                            },
                        },
                        {
                            type: 'string',
                            pattern: 'c$',
                        },
                        {
                            type: 'string',
                            pattern: 'd$',
                        },
                    ],
                },
            });
            expect(schema.minItems(0).minContains(2).toJSON({ openApi30: true })).to.deep.equal(
                schema.toJSON({ openApi30: true })
            );

            const oaValidator = compile(schema.toJSON({ openApi30: true }));
            expect(validator([['xb'], 'xc', 'xd', ['abc'], ['abbc']])).to.equal(true);
            expect(oaValidator([['xb'], 'xc', 'xd', ['abc'], ['abc']])).to.equal(false);
            // Contains not enforced
            expect(oaValidator([['xb'], 'xc', 'xd', ['ac']])).to.equal(true);
            // Contains not enforced
            expect(oaValidator([['ab'], 'xc', 'xd', ['abc'], ['abbc'], ['abbbc']])).to.equal(true);
            // Prefix items not enforced
            expect(oaValidator([['ab'], 'xd', 'xc', ['abc']])).to.equal(true);
            expect(oaValidator([['ab'], 'xc'])).to.equal(true);
            expect(oaValidator([['ab']])).to.equal(false);
        });

        test('Counts past the safe integers', () => {
            expect(
                arraySchema()
                    .minItems(2 ** 53)
                    .maxItems(1e20)
                    .contains(arraySchema())
                    .minContains(2 ** 53)
                    .maxContains(1e20)
                    .toJSON()
            ).to.deep.equal({
                type: 'array',
                minItems: 2 ** 53,
                maxItems: 1e20,
                contains: { type: 'array' },
                minContains: 2 ** 53,
                maxContains: 1e20,
            });
        });

        suite('Rejects a count the schema cannot hold', () => {
            const schema = arraySchema();

            for (const value of [Number.NaN, Number.NEGATIVE_INFINITY, -1, 1.5]) {
                test(`maxItems and maxContains ${value}`, () => {
                    const limit = `must be a non-negative integer, or Infinity for no limit, got ${value}`;
                    expect(() => schema.maxItems(value)).to.throw(RangeError, `maxItems ${limit}`);
                    expect(() => arraySchema({ maxItems: value })).to.throw(
                        RangeError,
                        `maxItems ${limit}`
                    );
                    expect(() => schema.maxContains(value)).to.throw(
                        RangeError,
                        `maxContains ${limit}`
                    );
                    expect(() => arraySchema({ maxContains: value })).to.throw(
                        RangeError,
                        `maxContains ${limit}`
                    );
                });
            }

            for (const value of [Number.NaN, Number.POSITIVE_INFINITY, -1, 1.5]) {
                test(`minItems and minContains ${value}`, () => {
                    const limit = `must be a non-negative integer, got ${value}`;
                    expect(() => schema.minItems(value)).to.throw(RangeError, `minItems ${limit}`);
                    expect(() => arraySchema({ minItems: value })).to.throw(
                        RangeError,
                        `minItems ${limit}`
                    );
                    expect(() => schema.minContains(value)).to.throw(
                        RangeError,
                        `minContains ${limit}`
                    );
                    expect(() => arraySchema({ minContains: value })).to.throw(
                        RangeError,
                        `minContains ${limit}`
                    );
                });
            }
        });

        test('Unset options', () => {
            const schema = arraySchema({
                minItems: 4,
                maxItems: 10,
                minContains: 0,
                maxContains: 5,
                uniqueItems: true,
            })
                .minItems(0)
                .maxItems(Number.POSITIVE_INFINITY)
                .uniqueItems(false);

            expect(schema.toJSON()).to.deep.equal({
                type: 'array',
            });

            const withContains = schema.contains(arraySchema());

            expect(withContains.toJSON()).to.deep.equal({
                type: 'array',
                contains: {
                    type: 'array',
                },
                minContains: 0,
                maxContains: 5,
            });

            expect(
                withContains.minContains(1).maxContains(Number.POSITIVE_INFINITY).toJSON()
            ).to.deep.equal({
                type: 'array',
                contains: {
                    type: 'array',
                },
            });
        });
    });

    suite('not', () => {
        test('Unsets nullable', () => {
            const baseSchema = arraySchema().items(neverSchema());
            expectTypeOf<SchemaType<typeof baseSchema>>().toEqualTypeOf<[]>();
            expectTypeOf<Parameters<(typeof baseSchema)['items']>[0]>().toExtend<{
                error: 'Error: items is already set.';
            }>();

            const nullableSchema = baseSchema.nullable();
            expectTypeOf<SchemaType<typeof nullableSchema>>().toEqualTypeOf<[] | null>();

            const stillNullableSchema = nullableSchema.not(arraySchema());
            expectTypeOf<SchemaType<typeof stillNullableSchema>>().toEqualTypeOf<[] | null>();

            // eslint-disable-next-line @typescript-eslint/no-unused-vars -- Only its type is asserted
            const notNullableSchema = stillNullableSchema.not(arraySchema().nullable());
            expectTypeOf<SchemaType<typeof notNullableSchema>>().toEqualTypeOf<[]>();
        });
    });

    test('Keeps the type of composed schemas', () => {
        const numbers = arraySchema(numberSchema()).nullable();
        const base = arraySchema(mergeSchema()).allOf(numbers);
        const nullable = base.nullable();
        const notNull = nullable.not(arraySchema().nullable());
        const items = arraySchema().allOf(numbers).items(mergeSchema());

        expectTypeOf<SchemaType<typeof nullable>>().toEqualTypeOf<(number[] & unknown[]) | null>();
        expectTypeOf<SchemaType<typeof notNull>>().toEqualTypeOf<number[] & unknown[]>();
        expectTypeOf<SchemaType<typeof items>>().toEqualTypeOf<number[] & unknown[]>();
        expect(items.toJSON()).to.deep.equal(base.toJSON());
        expect(notNull.toJSON()).to.include({ type: 'array' });
    });

    test('A nullable schema with only a then, or an else, still accepts null', () => {
        const base = arraySchema(stringSchema()).nullable();
        const withThen = base.if(arraySchema(), { then: arraySchema().uniqueItems(true) });
        const withElse = base.if(arraySchema().nullable(), { else: arraySchema() });

        expectTypeOf<string[] | null>().toExtend<SchemaType<typeof withThen>>();
        expectTypeOf<string[] | null>().toExtend<SchemaType<typeof withElse>>();
        expect(compile(withThen.toJSON())(null)).to.equal(true);
        expect(compile(withElse.toJSON())(null)).to.equal(true);
    });

    suite('minItems type', () => {
        test('requires that many items', () => {
            const one = arraySchema(stringSchema()).minItems(1);
            const three = arraySchema(stringSchema()).minItems(3);

            expectTypeOf<SchemaType<typeof one>>().toEqualTypeOf<[string, ...string[]]>();
            expectTypeOf<SchemaType<typeof three>>().toEqualTypeOf<
                [string, string, string, ...string[]]
            >();
            expect([one.toJSON().minItems, three.toJSON().minItems]).to.deep.equal([1, 3]);
        });

        test('rejects too few items', () => {
            const schema = arraySchema(stringSchema()).minItems(1);

            // @ts-expect-error
            const empty: SchemaType<typeof schema> = [];
            expect(compile(schema.toJSON())(empty)).to.equal(false);
        });

        test('beyond the cap is a plain array', () => {
            const schema = arraySchema(stringSchema()).minItems(4);

            expectTypeOf<SchemaType<typeof schema>>().toEqualTypeOf<string[]>();
            expect(schema.toJSON()).to.have.property('type', 'array');
        });

        test('a number variable is a plain array', () => {
            const minItems = Number('2');
            const schema = arraySchema(stringSchema()).minItems(minItems);

            expectTypeOf<SchemaType<typeof schema>>().toEqualTypeOf<string[]>();
            expect(schema.toJSON()).to.have.property('type', 'array');
        });

        test('resetting to 0 is a plain array', () => {
            const schema = arraySchema(stringSchema()).minItems(2).minItems(0);

            expectTypeOf<SchemaType<typeof schema>>().toEqualTypeOf<string[]>();
            expect(schema.toJSON()).to.have.property('type', 'array');
        });

        test('from the constructor', () => {
            const schema = arraySchema({ items: stringSchema(), minItems: 2 });

            expectTypeOf<SchemaType<typeof schema>>().toEqualTypeOf<
                [string, string, ...string[]]
            >();
            expect(schema.toJSON()).to.have.property('type', 'array');
        });

        test('without items', () => {
            const schema = arraySchema().minItems(1);

            expectTypeOf<SchemaType<typeof schema>>().toEqualTypeOf<[unknown, ...unknown[]]>();
            expect(schema.toJSON()).to.have.property('type', 'array');
        });

        test('after prefix items', () => {
            const schema = arraySchema(stringSchema()).prefixItem(numberSchema()).minItems(2);

            expectTypeOf<SchemaType<typeof schema>>().toEqualTypeOf<
                [number, string, ...string[]]
            >();
            expect(schema.toJSON()).to.have.property('type', 'array');
        });

        test('within prefix items', () => {
            const schema = arraySchema(stringSchema())
                .prefixItem(numberSchema())
                .prefixItem(numberSchema())
                .minItems(1);

            expectTypeOf<SchemaType<typeof schema>>().toEqualTypeOf<
                [number, number?, ...string[]]
            >();
            expect(schema.toJSON()).to.have.property('type', 'array');
        });

        test('prefix items with no minItems are optional, as the schema accepts an empty array', () => {
            const schema = arraySchema(stringSchema()).prefixItem(numberSchema());

            expectTypeOf<SchemaType<typeof schema>>().toEqualTypeOf<[number?, ...string[]]>();
            expect(compile(schema.toJSON(), { strictTuples: false })([])).to.equal(true);
        });

        test('prefix items within a minItems beyond the type cap are required', () => {
            const schema = arraySchema(ArraySchema.falseItems)
                .prefixItem(numberSchema())
                .prefixItem(numberSchema())
                .prefixItem(numberSchema())
                .prefixItem(numberSchema())
                .prefixItem(stringSchema())
                .minItems(4);

            expectTypeOf<SchemaType<typeof schema>>().toEqualTypeOf<
                [number, number, number, number, string?]
            >();
            expect(schema.toJSON()).to.have.property('minItems', 4);
        });

        test('prefix items with a minItems of unknown value are optional', () => {
            const minItems = 1 as number;
            const schema = arraySchema(stringSchema())
                .prefixItem(numberSchema())
                .minItems(minItems);

            expectTypeOf<SchemaType<typeof schema>>().toEqualTypeOf<[number?, ...string[]]>();
            expect(schema.toJSON()).to.have.property('minItems', 1);
        });

        test('more than prefix items, without items, is never', () => {
            const schema = arraySchema(ArraySchema.falseItems)
                .prefixItem(numberSchema())
                .minItems(2);

            expectTypeOf<SchemaType<typeof schema>>().toEqualTypeOf<never>();
            expect(schema.toJSON()).to.have.property('type', 'array');
        });

        test('nullable', () => {
            const schema = arraySchema(stringSchema()).minItems(1).nullable();

            expectTypeOf<SchemaType<typeof schema>>().toEqualTypeOf<[string, ...string[]] | null>();
            expect(schema.toJSON()).to.deep.include({ type: ['array', 'null'], minItems: 1 });
        });
    });

    test('prefixItems', () => {
        const schema = arraySchema().prefixItem(stringSchema());

        expectTypeOf<SchemaType<typeof schema>>().toEqualTypeOf<[string?, ...unknown[]]>();

        expect(schema.toJSON()).to.deep.equal({
            type: 'array',
            prefixItems: [
                {
                    type: 'string',
                },
            ],
        });
        expect(schema.toJSON({ openApi30: true })).to.deep.equal({
            type: 'array',
            items: {},
        });
    });

    suite('contains', () => {
        test('Extends any item', () => {
            const baseSchema = arraySchema();
            baseSchema.contains(arraySchema(stringSchema()));

            const itemsSchema = baseSchema.items(stringSchema().startsWith('a'));
            itemsSchema.contains(stringSchema().startsWith('ab'));

            const prefixSchema = itemsSchema.prefixItem(stringSchema().endsWith('d'));
            prefixSchema.contains(stringSchema().endsWith('cd'));
        });

        test('Omit min+max when missing contains', () => {
            const schema = arraySchema({
                maxContains: 5,
                minContains: 0,
            });

            expect(schema.toJSON()).to.deep.equal({
                type: 'array',
            });
            expect(schema.toJSON({ openApi30: true })).to.deep.equal({
                type: 'array',
                items: {},
            });

            const containsSchema = schema.contains(stringSchema().nullable());
            expectTypeOf<SchemaType<typeof containsSchema>>().toEqualTypeOf<unknown[]>();

            expect(containsSchema.toJSON()).to.deep.equal({
                type: 'array',
                contains: {
                    type: ['string', 'null'],
                },
                minContains: 0,
                maxContains: 5,
            });
            expect(containsSchema.toJSON({ openApi30: true })).to.deep.equal({
                type: 'array',
                items: {},
            });
            expect(containsSchema.minContains(4).toJSON({ openApi30: true })).to.deep.equal({
                type: 'array',
                items: {},
                minItems: 4,
            });
        });
    });

    suite('ref', () => {
        test('Applies defaults', () => {
            expect(
                arraySchema()
                    .contains(stringSchema())
                    .minContains(0)
                    .minItems(5)
                    .ref('/path/to/ref')
                    .minContains(1)
                    .minItems(0)
                    .toJSON()
            ).to.deep.equal({
                $ref: '/path/to/ref',
                minContains: 1,
                minItems: 0,
            });
        });
    });

    suite('Invalid types', () => {
        test('Contains only set once', () => {
            arraySchema()
                .contains(stringSchema())
                // @ts-expect-error
                .contains(stringSchema());
        });

        test('Items can only be set once', () => {
            arraySchema()
                .items(stringSchema())
                // @ts-expect-error
                .items(stringSchema());

            arraySchema({
                items: stringSchema(),
            })
                // @ts-expect-error
                .items(stringSchema());
        });
    });

    test('A reference keeps uniqueItems turned off', () => {
        expect(
            arraySchema().uniqueItems(true).ref('/path/to/ref').uniqueItems(false).toJSON()
        ).to.deep.equal({ $ref: '/path/to/ref', uniqueItems: false });
    });

    test('OpenAPI 3.0 adds no items where the type is left to the parent', () => {
        expect(
            arraySchema().allOf(arraySchema().minItems(1)).toJSON({ openApi30: true })
        ).to.deep.equal({ type: 'array', items: {}, allOf: [{ minItems: 1 }] });
    });
});
