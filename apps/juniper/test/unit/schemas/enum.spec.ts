import type { SchemaType } from 'juniper';
import { expectTypeOf } from 'expect-type';
import { expect } from '@leyman/expect';
import { EnumSchema, enumSchema, objectSchema } from 'juniper';
import { before, suite, test } from 'mocha-chain';
import { compile } from '#test/ajv.js';

suite('EnumSchema', () => {
    suite('toJSON', () => {
        test('success', () => {
            const schema = enumSchema({
                enum: [1, 'a', [false]] as const,
            })
                .enum(5 as const)
                .enums([null, 'z'] as const)
                .toJSON();

            expect(schema).to.deep.equal({
                enum: [1, 'a', [false], 5, null, 'z'],
            });
            expectTypeOf<SchemaType<typeof schema>>().toEqualTypeOf<
                1 | 5 | 'a' | 'z' | readonly [false] | null
            >();
            const validator = compile(schema);
            expect(validator([false])).to.equal(true);
            expect(validator(1)).to.equal(true);
            expect(validator('b')).to.equal(false);
        });

        test('Values written in place keep their literal types', () => {
            const schema = EnumSchema.create({ enum: ['a', 1] })
                .enum(true)
                .enums([null, { b: [2] }]);
            const variable: readonly string[] = ['a'];
            const wide = enumSchema({ enum: variable });

            expectTypeOf<SchemaType<typeof schema>>().toEqualTypeOf<
                1 | 'a' | true | { readonly b: readonly [2] } | null
            >();
            expect(schema.toJSON()).to.deep.equal({ enum: ['a', 1, true, null, { b: [2] }] });
            expectTypeOf(new EnumSchema({ enum: ['a'] })).toEqualTypeOf<EnumSchema<'a'>>();
            expectTypeOf<SchemaType<typeof wide>>().toEqualTypeOf<string>();
            expect(wide.toJSON()).to.deep.equal({ const: 'a' });
        });

        test('No values', () => {
            const schema = enumSchema();

            expectTypeOf<SchemaType<typeof schema>>().toEqualTypeOf<never>();
            expect(schema.toJSON()).to.deep.equal({ not: {} });
            expect(schema.toJSON({ openApi30: true })).to.deep.equal({ not: {} });
            expect(compile(schema.toJSON())(1)).to.equal(false);
        });

        suite('Single value', () => {
            const withSchema = before(() => ({
                schema: enumSchema({ enum: [123] })
                    .enum(123)
                    .enums([123]),
            }));

            withSchema.test('const', ({ schema }) => {
                expect(schema.toJSON()).to.deep.equal({
                    const: 123,
                });

                const validator = compile(schema.toJSON());
                expect(validator(123)).to.equal(true);
                expect(validator(124)).to.equal(false);
            });

            withSchema.test('openApi30', ({ schema }) => {
                expect(schema.toJSON({ openApi30: true })).to.deep.equal({
                    enum: [123],
                });

                const validator = compile(schema.toJSON({ openApi30: true }));
                expect(validator(123)).to.equal(true);
                expect(validator(124)).to.equal(false);
            });
        });
    });

    test('Annotations keep the values', () => {
        expect(
            enumSchema({ enum: ['a', 'b'] })
                .title('Letter')
                .toJSON()
        ).to.deep.equal({
            enum: ['a', 'b'],
            title: 'Letter',
        });
    });

    test('Rejects null when it is not a value', () => {
        expect(
            objectSchema()
                .nullable()
                .allOf(enumSchema({ enum: [{ foo: 'abc' }] }))
                .toJSON().type
        ).to.equal('object');
    });

    suite('Invalid types', () => {
        test('Blocked methods', () => {
            // eslint-disable-next-line @typescript-eslint/no-unused-vars -- Only its type is asserted
            const schema = enumSchema();

            expectTypeOf<(typeof schema)['allOf']>().toBeNever();
            expectTypeOf<(typeof schema)['anyOf']>().toBeNever();
            expectTypeOf<(typeof schema)['if']>().toBeNever();
            expectTypeOf<(typeof schema)['not']>().toBeNever();
            expectTypeOf<(typeof schema)['nullable']>().toBeNever();
            expectTypeOf<(typeof schema)['oneOf']>().toBeNever();
        });
    });
});
