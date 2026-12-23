import type { SchemaType } from 'juniper';
import { expectTypeOf } from 'expect-type';
import { expect } from '@leyman/expect';
import { numberSchema } from 'juniper';
import { suite, test } from 'mocha-chain';
import { compile } from '#test/ajv.js';

suite('NumberSchema', () => {
    suite('keywords', () => {
        test('options', () => {
            const schema = numberSchema({
                minimum: 4,
                maximum: 10,
                multipleOf: 3,
                type: 'number',
            }).toJSON();

            expect(schema).to.deep.equal({
                type: 'number',
                minimum: 4,
                maximum: 10,
                multipleOf: 3,
            });
            expectTypeOf<SchemaType<typeof schema>>().toEqualTypeOf<number>();
        });

        test('methods', () => {
            const schema = numberSchema()
                .exclusiveMaximum(20)
                .exclusiveMinimum(-5)
                .type('integer')
                .toJSON();

            expect(schema).to.deep.equal({
                type: 'integer',
                exclusiveMaximum: 20,
                exclusiveMinimum: -5,
            });

            const validator = compile(schema);
            expect(validator(10)).to.equal(true);
            expect(validator(20)).to.equal(false);
            expect(validator(1.5)).to.equal(false);
        });

        test('Unset options', () => {
            const schema = numberSchema()
                .exclusiveMaximum(20)
                .exclusiveMinimum(-5)
                .maximum(Number.POSITIVE_INFINITY)
                .minimum(Number.NEGATIVE_INFINITY)
                .type('integer')
                .type('number')
                .toJSON();

            expect(schema).to.deep.equal({
                type: 'number',
            });
        });

        suite('Rejects a value the schema cannot hold', () => {
            const schema = numberSchema();

            for (const value of [
                Number.NaN,
                Number.POSITIVE_INFINITY,
                Number.NEGATIVE_INFINITY,
                0,
                -2,
            ]) {
                test(`multipleOf ${value}`, () => {
                    const message = `multipleOf must be a finite number above 0, got ${value}`;
                    expect(() => schema.multipleOf(value)).to.throw(RangeError, message);
                    expect(() => numberSchema({ multipleOf: [2, value] })).to.throw(
                        RangeError,
                        message
                    );
                });
            }

            for (const value of [Number.NaN, Number.NEGATIVE_INFINITY]) {
                test(`maximum ${value}`, () => {
                    expect(() => schema.maximum(value)).to.throw(
                        RangeError,
                        `maximum must be a finite number, or Infinity for no limit, got ${value}`
                    );
                    expect(() => numberSchema({ maximum: value })).to.throw(RangeError, 'maximum');
                    expect(() => schema.exclusiveMaximum(value)).to.throw(
                        RangeError,
                        `exclusiveMaximum must be a finite number, or Infinity for no limit, got ${value}`
                    );
                    expect(() => numberSchema({ maximum: { value, exclusive: true } })).to.throw(
                        RangeError,
                        'exclusiveMaximum'
                    );
                });
            }

            for (const value of [Number.NaN, Number.POSITIVE_INFINITY]) {
                test(`minimum ${value}`, () => {
                    expect(() => schema.minimum(value)).to.throw(
                        RangeError,
                        `minimum must be a finite number, or -Infinity for no limit, got ${value}`
                    );
                    expect(() => numberSchema({ minimum: value })).to.throw(RangeError, 'minimum');
                    expect(() => schema.exclusiveMinimum(value)).to.throw(
                        RangeError,
                        `exclusiveMinimum must be a finite number, or -Infinity for no limit, got ${value}`
                    );
                    expect(() => numberSchema({ minimum: { value, exclusive: true } })).to.throw(
                        RangeError,
                        'exclusiveMinimum'
                    );
                });
            }

            test('An exclusive limit of the infinity that sets none is left out', () => {
                expect(
                    schema
                        .exclusiveMaximum(Number.POSITIVE_INFINITY)
                        .exclusiveMinimum(Number.NEGATIVE_INFINITY)
                        .toJSON()
                ).to.deep.equal({ type: 'number' });
            });
        });
    });

    suite('multipleOf', () => {
        test('GCD of multipleOf integers', () => {
            const schema = numberSchema({
                multipleOf: [1.5, 4, 6],
            })
                .multipleOf(5)
                .toJSON();

            expect(schema).to.deep.equal({
                type: 'number',
                multipleOf: 60,
                allOf: [
                    {
                        multipleOf: 1.5,
                    },
                ],
            });
        });

        test('Integers whose least common multiple is unsafe are not merged', () => {
            const schema = numberSchema().multipleOf(94_906_267).multipleOf(94_906_265).toJSON();

            // The product is 9007199326062755, which is above Number.MAX_SAFE_INTEGER
            expect(schema).to.deep.equal({
                type: 'number',
                multipleOf: 94_906_267,
                allOf: [
                    {
                        multipleOf: 94_906_265,
                    },
                ],
            });
        });

        test('Unsafe integers are not merged', () => {
            const unsafe = 2 ** 53 + 2;
            const schema = numberSchema({
                multipleOf: 3,
            })
                .multipleOf(unsafe)
                .toJSON();

            // Least common multiple (3 * unsafe) is not representable as a number
            expect(schema).to.deep.equal({
                type: 'number',
                multipleOf: 3,
                allOf: [
                    {
                        multipleOf: unsafe,
                    },
                ],
            });
        });

        test('Single float multiple', () => {
            const schema = numberSchema({
                multipleOf: 1.5,
            }).toJSON();

            expect(schema).to.deep.equal({
                type: 'number',
                multipleOf: 1.5,
            });
        });

        test('Many float multiple', () => {
            const schema = numberSchema({
                multipleOf: 1.5,
            })
                .multipleOf(3.3)
                .toJSON();

            expect(schema).to.deep.equal({
                type: 'number',
                multipleOf: 1.5,
                allOf: [
                    {
                        multipleOf: 3.3,
                    },
                ],
            });
        });
    });

    suite('ref', () => {
        test('A stricter limit of the other form is written alone', () => {
            const inclusive = numberSchema({ minimum: 1, maximum: 9 }).ref('/path/to/ref');
            const exclusive = numberSchema().exclusiveMinimum(1).exclusiveMaximum(9);

            expect(inclusive.exclusiveMinimum(1).exclusiveMaximum(8).toJSON()).to.deep.equal({
                $ref: '/path/to/ref',
                exclusiveMinimum: 1,
                exclusiveMaximum: 8,
            });
            expect(exclusive.ref('/path/to/ref').minimum(2).maximum(8).toJSON()).to.deep.equal({
                $ref: '/path/to/ref',
                minimum: 2,
                maximum: 8,
            });
            expect(
                exclusive.ref('/path/to/ref').minimum(2).maximum(8).toJSON({ openApi30: true })
            ).to.deep.equal({
                $ref: '/path/to/ref',
                minimum: 2,
                exclusiveMinimum: false,
                maximum: 8,
                exclusiveMaximum: false,
            });
        });

        test('Fails when a limit is dropped or loosened to the other form', () => {
            const inclusive = numberSchema({ minimum: 1, maximum: 9 }).ref('/path/to/ref');
            const exclusive = numberSchema()
                .exclusiveMinimum(1)
                .exclusiveMaximum(9)
                .ref('/path/to/ref');

            for (const [schema, keyword] of [
                [inclusive.minimum(Number.NEGATIVE_INFINITY), 'minimum'],
                [inclusive.exclusiveMinimum(0), 'minimum'],
                [inclusive.maximum(Number.POSITIVE_INFINITY), 'maximum'],
                [inclusive.exclusiveMaximum(10), 'maximum'],
                [exclusive.minimum(1), 'exclusiveMinimum'],
                [exclusive.exclusiveMinimum(Number.NEGATIVE_INFINITY), 'exclusiveMinimum'],
                [exclusive.maximum(9), 'exclusiveMaximum'],
                [exclusive.exclusiveMaximum(Number.POSITIVE_INFINITY), 'exclusiveMaximum'],
            ] as const) {
                expect(() => schema.toJSON()).to.throw(
                    `Cannot drop "${keyword}" from the schema at "/path/to/ref"`
                );
            }
        });
    });

    suite('composite', () => {
        test('allOf', () => {
            const schema = numberSchema<1 | 2 | 3 | 4>()
                .nullable()
                .allOf(numberSchema<3 | 4 | 5>().nullable());
            expectTypeOf<SchemaType<typeof schema>>().toEqualTypeOf<3 | 4 | null>();

            expect(schema.toJSON()).to.deep.equal({
                type: ['number', 'null'],
                allOf: [{}],
            });

            const nonNullableSchema = schema.allOf(numberSchema<4 | 5 | 6>());
            expectTypeOf<SchemaType<typeof nonNullableSchema>>().toEqualTypeOf<4>();

            expect(nonNullableSchema.toJSON()).to.deep.equal({
                type: 'number',
                allOf: [{}, {}],
            });

            const integerSchema = nonNullableSchema.allOf(numberSchema({ type: 'integer' }));
            expectTypeOf<SchemaType<typeof integerSchema>>().toEqualTypeOf<4>();

            expect(integerSchema.toJSON({ openApi30: true })).to.deep.equal({
                type: 'integer',
                allOf: [{}, {}, {}],
            });
        });

        test('anyOf', () => {
            const schema = numberSchema<1 | 2 | 3 | 4>()
                .anyOf([numberSchema(), numberSchema().nullable()])
                .nullable()
                .anyOf([numberSchema<3>(), numberSchema<4>().nullable()]);

            expectTypeOf<SchemaType<typeof schema>>().toEqualTypeOf<3 | 4 | null>();

            expect(schema.toJSON()).to.deep.equal({
                type: ['number', 'null'],
                anyOf: [{ type: 'number' }, {}],
                allOf: [
                    {
                        anyOf: [{ type: 'number' }, {}],
                    },
                ],
            });

            const notNullableSchema = schema.anyOf([numberSchema()]);
            expectTypeOf<SchemaType<typeof notNullableSchema>>().toEqualTypeOf<3 | 4>();

            expect(notNullableSchema.toJSON()).to.deep.equal({
                type: 'number',
                anyOf: [{}, {}],
                allOf: [
                    {
                        anyOf: [{}, {}],
                    },
                    {
                        anyOf: [{}],
                    },
                ],
            });

            const integerSchema = schema.anyOf([numberSchema({ type: 'integer' })]);

            expect(integerSchema.toJSON()).to.deep.equal({
                type: 'integer',
                anyOf: [{}, {}],
                allOf: [
                    {
                        anyOf: [{}, {}],
                    },
                    {
                        anyOf: [{}],
                    },
                ],
            });
            compile(integerSchema.toJSON({ openApi30: true }));

            expectTypeOf<SchemaType<typeof neverSchema>>().toEqualTypeOf<never>();

            const neverSchema = numberSchema().nullable().anyOf([]);
            expectTypeOf<SchemaType<typeof neverSchema>>().toEqualTypeOf<never>();
            expect(neverSchema.toJSON()).to.deep.equal({
                type: 'number',
                anyOf: [],
            });
        });

        test('oneOf', () => {
            const schema = numberSchema<1 | 2 | 3 | 4>()
                .oneOf([numberSchema(), numberSchema().nullable()])
                .nullable()
                .oneOf([numberSchema<3>(), numberSchema<4>().nullable()]);

            expectTypeOf<SchemaType<typeof schema>>().toEqualTypeOf<3 | 4 | null>();

            expect(schema.toJSON()).to.deep.equal({
                type: ['number', 'null'],
                oneOf: [{ type: 'number' }, {}],
                allOf: [
                    {
                        oneOf: [{ type: 'number' }, {}],
                    },
                ],
            });

            const notNullableSchema = schema.oneOf([numberSchema()]);
            expectTypeOf<SchemaType<typeof notNullableSchema>>().toEqualTypeOf<3 | 4>();

            expect(notNullableSchema.toJSON()).to.deep.equal({
                type: 'number',
                oneOf: [{}, {}],
                allOf: [
                    {
                        oneOf: [{}, {}],
                    },
                    {
                        oneOf: [{}],
                    },
                ],
            });

            const integerSchema = schema.oneOf([numberSchema({ type: 'integer' })]);

            expect(integerSchema.toJSON()).to.deep.equal({
                type: 'integer',
                oneOf: [{}, {}],
                allOf: [
                    {
                        oneOf: [{}, {}],
                    },
                    {
                        oneOf: [{}],
                    },
                ],
            });
            compile(integerSchema.toJSON({ openApi30: true }));

            expectTypeOf<SchemaType<typeof neverSchema>>().toEqualTypeOf<never>();

            const neverSchema = numberSchema().nullable().oneOf([]);
            expectTypeOf<SchemaType<typeof neverSchema>>().toEqualTypeOf<never>();
            expect(neverSchema.toJSON()).to.deep.equal({
                type: 'number',
                oneOf: [],
            });
        });
    });

    suite('toJSON', () => {
        suite('Integer and number', () => {
            test('Integer in number', () => {
                const schema = numberSchema()
                    .not(numberSchema({ type: 'integer', multipleOf: 5 }))
                    .if(numberSchema({ type: 'integer', minimum: 0 }), {
                        then: numberSchema({ type: 'integer', maximum: 100 }),
                    })
                    .toJSON();

                expect(schema).to.deep.equal({
                    type: 'number',
                    allOf: [
                        {
                            if: {
                                type: 'integer',
                                minimum: 0,
                            },
                            then: {
                                type: 'integer',
                                maximum: 100,
                            },
                        },
                    ],
                    not: {
                        type: 'integer',
                        multipleOf: 5,
                    },
                });
            });

            test('All Integers in number', () => {
                const schema = numberSchema()
                    .not(numberSchema({ type: 'integer', multipleOf: 5 }))
                    .if(numberSchema({ type: 'integer', minimum: 0 }), {
                        then: numberSchema({ type: 'integer', maximum: 100 }),
                    })
                    .if(numberSchema({ type: 'integer', minimum: 0 }), {
                        else: numberSchema({ type: 'integer', multipleOf: 5 }),
                    })
                    .toJSON();

                expect(schema).to.deep.equal({
                    type: 'integer',
                    allOf: [
                        {
                            if: {
                                minimum: 0,
                            },
                            then: {
                                maximum: 100,
                            },
                            else: {
                                multipleOf: 5,
                            },
                        },
                    ],
                    not: {
                        multipleOf: 5,
                    },
                });
            });

            test('Number in integer', () => {
                const schema = numberSchema({ type: 'integer' })
                    .not(numberSchema({ multipleOf: 5 }))
                    .if(numberSchema({ minimum: 0 }), {
                        then: numberSchema({ maximum: 100 }),
                    })
                    .toJSON();

                expect(schema).to.deep.equal({
                    type: 'integer',
                    allOf: [
                        {
                            if: {
                                minimum: 0,
                            },
                            then: {
                                maximum: 100,
                            },
                        },
                    ],
                    not: {
                        multipleOf: 5,
                    },
                });
            });
        });

        test('Open Api 3.0', () => {
            const schema = numberSchema()
                .exclusiveMaximum(20)
                .exclusiveMinimum(-5)
                .toJSON({ openApi30: true });

            expect(schema).to.deep.equal({
                type: 'number',
                maximum: 20,
                exclusiveMaximum: true,
                minimum: -5,
                exclusiveMinimum: true,
            });
        });
    });
});
