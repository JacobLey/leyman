import type { NullSchema, SchemaType } from 'juniper';
import { expectTypeOf } from 'expect-type';
import { expect } from '@leyman/expect';
import { nullSchema } from 'juniper';
import { suite, test } from 'mocha-chain';
import { compile } from '#test/ajv.js';

suite('NullSchema', () => {
    suite('toJSON', () => {
        test('success', () => {
            const schema = nullSchema().toJSON();

            expect(schema).to.deep.equal({
                type: 'null',
            });
            const validator = compile<SchemaType<typeof schema>>(schema);
            expectTypeOf<SchemaType<typeof schema>>().toEqualTypeOf<null>();
            expect(validator(null)).to.equal(true);
        });

        test('openApi30', () => {
            const schema = nullSchema({
                description: 'type null is not supported',
            }).toJSON({ openApi30: true });

            expect(schema).to.deep.equal({
                enum: [null],
                description: 'type null is not supported',
            });
            const validator = compile<SchemaType<typeof schema>>(schema);
            expect(validator(null)).to.equal(true);
        });

        test('nullable(), reachable without types, does not repeat null', () => {
            const schema = (nullSchema() as unknown as { nullable: () => NullSchema }).nullable();

            expect(schema.toJSON()).to.deep.equal({ type: 'null' });
            expect(schema.toJSON({ openApi30: true })).to.deep.equal({ enum: [null] });
            expect(compile(schema.toJSON())(null)).to.equal(true);
        });
    });

    suite('Invalid types', () => {
        test('Blocked methods', () => {
            // eslint-disable-next-line @typescript-eslint/no-unused-vars -- Only its type is asserted
            const schema = nullSchema();

            expectTypeOf<(typeof schema)['if']>().toBeNever();
            expectTypeOf<(typeof schema)['not']>().toBeNever();
            expectTypeOf<(typeof schema)['nullable']>().toBeNever();
        });
    });
});
