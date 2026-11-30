import type { KnownFormat, SchemaType, StringSchema } from 'juniper';
import { expectTypeOf } from 'expect-type';
import { expect } from '@leyman/expect';
import { stringSchema } from 'juniper';
import { before, suite, test } from 'mocha-chain';
import { compile } from '#test/ajv.js';

suite('StringSchema', () => {
    suite('keywords', () => {
        suite('options', () => {
            test('success', () => {
                const schema = stringSchema({
                    minLength: 4,
                    maxLength: 10,
                    pattern: 'un?esca$-ed^',
                    format: 'date-time',
                    contentEncoding: 'base64',
                    contentMediaType: 'image/png',
                }).toJSON();

                expect(schema).to.deep.equal({
                    type: 'string',
                    minLength: 4,
                    maxLength: 10,
                    pattern: 'un?esca$-ed^',
                    format: 'date-time',
                    contentEncoding: 'base64',
                    contentMediaType: 'image/png',
                });
                expectTypeOf<SchemaType<typeof schema>>().toEqualTypeOf<string>();
            });

            test('Multiple patterns', () => {
                const schema = stringSchema({
                    pattern: ['a', 'b'],
                }).toJSON();

                expect(schema).to.deep.equal({
                    type: 'string',
                    pattern: 'a',
                    allOf: [{ pattern: 'b' }],
                });
            });

            test('An empty pattern keeps the patterns after it', () => {
                const schema = stringSchema({
                    pattern: ['', 'b'],
                }).toJSON();

                expect(schema).to.deep.equal({
                    type: 'string',
                    pattern: '',
                    allOf: [{ pattern: 'b' }],
                });
            });
        });

        test('methods', () => {
            const schema = stringSchema()
                .minLength(4)
                .maxLength(10)
                .pattern('cd')
                .format('date-time')
                .contentEncoding('base64')
                .contentMediaType('image/png')
                .startsWith('a')
                .endsWith('f')
                .contains('$c')
                .contains('d^')
                .default('ad^$cf')
                .toJSON();

            expect(schema).to.deep.equal({
                type: 'string',
                minLength: 4,
                maxLength: 10,
                pattern: 'cd',
                format: 'date-time',
                contentEncoding: 'base64',
                contentMediaType: 'image/png',
                default: 'ad^$cf',
                allOf: [
                    {
                        pattern: '^a',
                    },
                    {
                        pattern: 'f$',
                    },
                    {
                        pattern: String.raw`\$c`,
                    },
                    {
                        pattern: String.raw`d\^`,
                    },
                ],
            });

            const validator = compile(schema, {
                formats: {
                    'date-time': true,
                },
            });
            expectTypeOf<SchemaType<typeof schema>>().toEqualTypeOf<
                `${string}$c${string}` & `${string}d^${string}` & `${string}f` & `a${string}`
            >();
            expect(validator('ab$cd^ef')).to.equal(true);
        });

        test('OpenAPI 3.0 omits content keywords', () => {
            const schema = stringSchema()
                .format('byte')
                .contentEncoding('base64')
                .contentMediaType('image/png');

            expect(schema.toJSON({ openApi30: true })).to.deep.equal({
                type: 'string',
                format: 'byte',
            });
        });

        test('format accepts known and custom formats', () => {
            // Known formats stay in the type (for autocomplete) instead of widening to `string`
            expectTypeOf<Parameters<StringSchema<string>['format']>[0]>().toEqualTypeOf<
                KnownFormat | (string & {}) | null
            >();
            expect(stringSchema().format('uuid').toJSON()).to.deep.equal({
                type: 'string',
                format: 'uuid',
            });
            expect(stringSchema({ format: 'my-format' }).toJSON()).to.deep.equal({
                type: 'string',
                format: 'my-format',
            });
        });

        test('Unset options', () => {
            const schema = stringSchema({
                minLength: 4,
                maxLength: 10,
                format: 'date-time',
                contentEncoding: 'base64',
                contentMediaType: 'image/png',
            })
                .minLength(0)
                .maxLength(Number.POSITIVE_INFINITY)
                .format(null)
                .contentEncoding(null)
                .contentMediaType(null)
                .toJSON();

            expect(schema).to.deep.equal({
                type: 'string',
            });
        });

        test('Lengths past the safe integers', () => {
            expect(
                stringSchema()
                    .minLength(2 ** 53)
                    .maxLength(1e20)
                    .toJSON()
            ).to.deep.equal({
                type: 'string',
                minLength: 2 ** 53,
                maxLength: 1e20,
            });
            expect(stringSchema({ minLength: 1e20 }).toJSON()).to.deep.equal({
                type: 'string',
                minLength: 1e20,
            });
        });

        suite('Rejects a length the schema cannot hold', () => {
            const schema = stringSchema();

            for (const value of [Number.NaN, Number.NEGATIVE_INFINITY, -1, 1.5]) {
                test(`maxLength ${value}`, () => {
                    const message = `maxLength must be a non-negative integer, or Infinity for no limit, got ${value}`;
                    expect(() => schema.maxLength(value)).to.throw(RangeError, message);
                    expect(() => stringSchema({ maxLength: value })).to.throw(RangeError, message);
                });
            }

            for (const value of [Number.NaN, Number.POSITIVE_INFINITY, -1, 1.5]) {
                test(`minLength ${value}`, () => {
                    const message = `minLength must be a non-negative integer, got ${value}`;
                    expect(() => schema.minLength(value)).to.throw(RangeError, message);
                    expect(() => stringSchema({ minLength: value })).to.throw(RangeError, message);
                });
            }
        });
    });

    suite('if', () => {
        suite('Then and else', () => {
            test('success', () => {
                const schema = stringSchema()
                    .pattern('1')
                    .pattern('2')
                    .if(stringSchema().startsWith('a').nullable(), {
                        then: stringSchema().endsWith('c'),
                        else: stringSchema().contains('b').nullable(),
                    });

                const json = schema.toJSON();

                expect(json).to.deep.equal({
                    type: 'string',
                    pattern: '1',
                    allOf: [
                        {
                            pattern: '2',
                            if: {
                                pattern: '^a',
                            },
                            then: {
                                pattern: 'c$',
                            },
                            else: {
                                pattern: 'b',
                            },
                        },
                    ],
                });

                const validator = compile(json);
                expectTypeOf<SchemaType<typeof schema>>().toEqualTypeOf<
                    `${string}b${string}` | (`${string}c` & `a${string}`)
                >();
                expect(validator('12b34')).to.equal(true);
                expect(validator('a12c')).to.equal(true);
                expect(validator('a1b2c')).to.equal(true);
                expect(validator('12c')).to.equal(false);
                expect(validator('a12')).to.equal(false);
            });

            test('Open API 3.0', () => {
                const schema = stringSchema()
                    .pattern('1')
                    .pattern('2')
                    .if(stringSchema().startsWith('a').nullable(), {
                        then: stringSchema().endsWith('c'),
                        else: stringSchema().contains('b').nullable(),
                    });

                const json = schema.toJSON({ openApi30: true });

                expect(json).to.deep.equal({
                    type: 'string',
                    pattern: '1',
                    allOf: [
                        {
                            pattern: '2',
                            anyOf: [
                                {
                                    pattern: '^a',
                                },
                                {
                                    pattern: 'b',
                                },
                            ],
                        },
                    ],
                    anyOf: [
                        {
                            not: {
                                pattern: '^a',
                            },
                        },
                        {
                            pattern: 'c$',
                        },
                    ],
                });

                const validator = compile(json);
                expect(validator('12b34')).to.equal(true);
                expect(validator('a12c')).to.equal(true);
                expect(validator('a1b2c')).to.equal(true);
                expect(validator('12c')).to.equal(false);
                expect(validator('a12')).to.equal(false);
            });
        });

        suite('Only then', () => {
            const withSchema = before(() => {
                const schema = stringSchema()
                    .contains('b')
                    .if(stringSchema().startsWith('a'), {
                        then: stringSchema().nullable().endsWith('c'),
                    });

                expectTypeOf<SchemaType<typeof schema>>().toEqualTypeOf<
                    `${string}b${string}` | (`${string}b${string}` & `${string}c` & `a${string}`)
                >();

                return { schema };
            });

            withSchema.test('success', ({ schema }) => {
                const json = schema.toJSON();

                expect(json).to.deep.equal({
                    type: 'string',
                    pattern: 'b',
                    allOf: [
                        {
                            if: {
                                pattern: '^a',
                            },
                            then: {
                                pattern: 'c$',
                            },
                        },
                    ],
                });

                const validator = compile(json);
                expect(validator('abc')).to.equal(true);
                expect(validator('b')).to.equal(true);
                expect(validator('ab')).to.equal(false);
            });

            withSchema.test('Open API 3.0', ({ schema }) => {
                const json = schema.toJSON({ openApi30: true });

                expect(json).to.deep.equal({
                    type: 'string',
                    pattern: 'b',
                    anyOf: [
                        {
                            not: {
                                pattern: '^a',
                            },
                        },
                        {
                            pattern: 'c$',
                        },
                    ],
                });

                const validator = compile(json);
                expect(validator('abc')).to.equal(true);
                expect(validator('b')).to.equal(true);
                expect(validator('ab')).to.equal(false);
            });
        });

        suite('Only else', () => {
            const withSchema = before(() => {
                const schema = stringSchema()
                    .contains('b')
                    .if(stringSchema().startsWith('a'), {
                        else: stringSchema().endsWith('c'),
                    });

                expectTypeOf<SchemaType<typeof schema>>().toEqualTypeOf<
                    `${string}b${string}` & (`${string}c` | `a${string}`)
                >();

                return { schema };
            });

            withSchema.test('success', ({ schema }) => {
                const json = schema.toJSON();

                expect(json).to.deep.equal({
                    type: 'string',
                    pattern: 'b',
                    if: {
                        pattern: '^a',
                    },
                    else: {
                        pattern: 'c$',
                    },
                });

                const validator = compile(json);
                expect(validator('ab')).to.equal(true);
                expect(validator('bc')).to.equal(true);
                expect(validator('abc')).to.equal(true);
                expect(validator('b')).to.equal(false);
            });

            withSchema.test('Open API 3.0', ({ schema }) => {
                const json = schema.toJSON({ openApi30: true });

                expect(json).to.deep.equal({
                    type: 'string',
                    pattern: 'b',
                    anyOf: [
                        {
                            pattern: '^a',
                        },
                        {
                            pattern: 'c$',
                        },
                    ],
                });

                const validator = compile(json);
                expect(validator('ab')).to.equal(true);
                expect(validator('bc')).to.equal(true);
                expect(validator('abc')).to.equal(true);
                expect(validator('b')).to.equal(false);
            });
        });
    });

    suite('ref', () => {
        test('Applies defaults', () => {
            expect(
                stringSchema()
                    .maxLength(10)
                    .minLength(5)
                    .ref('/path/to/ref')
                    .maxLength(Number.POSITIVE_INFINITY)
                    .minLength(0)
                    .toJSON()
            ).to.deep.equal({
                $ref: '/path/to/ref',
                maxLength: 1e308,
                minLength: 0,
            });
        });
    });

    suite('composite', () => {
        test('allOf', () => {
            const schema = stringSchema()
                .contains('a')
                .nullable()
                .allOf(stringSchema().startsWith('b').nullable());

            expectTypeOf<SchemaType<typeof schema>>().toEqualTypeOf<
                (`${string}a${string}` & `b${string}`) | null
            >();

            expect(schema.toJSON()).to.deep.equal({
                type: ['string', 'null'],
                pattern: 'a',
                allOf: [
                    {
                        pattern: '^b',
                    },
                ],
            });

            const notNullableSchema = schema.allOf(stringSchema().endsWith('c'));

            expectTypeOf<SchemaType<typeof notNullableSchema>>().toEqualTypeOf<
                `${string}a${string}` & `${string}c` & `b${string}`
            >();

            expect(notNullableSchema.toJSON()).to.deep.equal({
                type: 'string',
                pattern: 'a',
                allOf: [
                    {
                        pattern: '^b',
                    },
                    {
                        pattern: 'c$',
                    },
                ],
            });
        });

        test('anyOf', () => {
            const schema = stringSchema()
                .contains('a')
                .anyOf([stringSchema().startsWith('b'), stringSchema().nullable().startsWith('c')])
                .nullable();

            expectTypeOf<SchemaType<typeof schema>>().toEqualTypeOf<
                (`${string}a${string}` & (`b${string}` | `c${string}`)) | null
            >();

            expect(schema.toJSON()).to.deep.equal({
                type: ['string', 'null'],
                pattern: 'a',
                anyOf: [
                    {
                        type: 'string',
                        pattern: '^b',
                    },
                    {
                        pattern: '^c',
                    },
                ],
            });
            expect(schema.toJSON({ openApi30: true })).to.deep.equal({
                type: 'string',
                nullable: true,
                pattern: 'a',
                anyOf: [
                    {
                        type: 'string',
                        pattern: '^b',
                    },
                    {
                        pattern: '^c',
                    },
                ],
            });

            const notNullableSchema = schema.anyOf([stringSchema().endsWith('d')]);
            expectTypeOf<SchemaType<typeof notNullableSchema>>().toEqualTypeOf<
                `${string}a${string}` & `${string}d` & (`b${string}` | `c${string}`)
            >();

            expect(notNullableSchema.toJSON()).to.deep.equal({
                type: 'string',
                pattern: 'a',
                anyOf: [{ pattern: '^b' }, { pattern: '^c' }],
                allOf: [
                    {
                        anyOf: [{ pattern: 'd$' }],
                    },
                ],
            });

            const neverSchema = notNullableSchema.anyOf([]);

            expectTypeOf<SchemaType<typeof neverSchema>>().toEqualTypeOf<never>();

            expect(neverSchema.toJSON({ openApi30: true })).to.deep.equal({
                type: 'string',
                pattern: 'a',
                anyOf: [{ pattern: '^b' }, { pattern: '^c' }],
                allOf: [
                    {
                        anyOf: [{ pattern: 'd$' }],
                    },
                    { anyOf: [] },
                ],
            });

            // eslint-disable-next-line @typescript-eslint/no-unused-vars -- Only its type is asserted
            const neverSchema2 = stringSchema().nullable().anyOf([]);
            expectTypeOf<SchemaType<typeof neverSchema2>>().toEqualTypeOf<never>();
        });

        test('oneOf', () => {
            const schema = stringSchema()
                .contains('a')
                .oneOf([stringSchema().startsWith('b'), stringSchema().nullable().startsWith('c')])
                .nullable();

            expectTypeOf<SchemaType<typeof schema>>().toEqualTypeOf<
                (`${string}a${string}` & (`b${string}` | `c${string}`)) | null
            >();

            expect(schema.toJSON()).to.deep.equal({
                type: ['string', 'null'],
                pattern: 'a',
                oneOf: [
                    {
                        type: 'string',
                        pattern: '^b',
                    },
                    {
                        pattern: '^c',
                    },
                ],
            });

            const notNullableSchema = schema.oneOf([stringSchema().endsWith('d')]);
            expectTypeOf<SchemaType<typeof notNullableSchema>>().toEqualTypeOf<
                `${string}a${string}` & `${string}d` & (`b${string}` | `c${string}`)
            >();

            expect(notNullableSchema.toJSON()).to.deep.equal({
                type: 'string',
                pattern: 'a',
                oneOf: [{ pattern: '^b' }, { pattern: '^c' }],
                allOf: [
                    {
                        oneOf: [{ pattern: 'd$' }],
                    },
                ],
            });

            const neverSchema = notNullableSchema.oneOf([]);
            expectTypeOf<SchemaType<typeof neverSchema>>().toEqualTypeOf<never>();

            expect(neverSchema.toJSON()).to.deep.equal({
                type: 'string',
                pattern: 'a',
                oneOf: [{ pattern: '^b' }, { pattern: '^c' }],
                allOf: [
                    {
                        oneOf: [{ pattern: 'd$' }],
                    },
                    { oneOf: [] },
                ],
            });

            // eslint-disable-next-line @typescript-eslint/no-unused-vars -- Only its type is asserted
            const neverSchema2 = stringSchema().nullable().oneOf([]);
            expectTypeOf<SchemaType<typeof neverSchema2>>().toEqualTypeOf<never>();

            const notReallyNullableSchema = schema.oneOf([
                stringSchema().endsWith('d').nullable(),
                stringSchema().endsWith('e').nullable(),
            ]);
            expectTypeOf<SchemaType<typeof notReallyNullableSchema>>().toEqualTypeOf<
                | (`${string}a${string}` &
                      (`${string}d` | `${string}e`) &
                      (`b${string}` | `c${string}`))
                | null
            >();

            expect(notReallyNullableSchema.toJSON()).to.deep.equal({
                type: 'string',
                pattern: 'a',
                oneOf: [{ pattern: '^b' }, { pattern: '^c' }],
                allOf: [
                    {
                        oneOf: [{ pattern: 'd$' }, { pattern: 'e$' }],
                    },
                ],
            });
        });
    });
});
