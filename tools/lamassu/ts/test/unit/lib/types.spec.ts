import { expect } from '@leyman/expect';
import { suite, test } from 'mocha-chain';
import { parseFactType, parseValueType, toRuntimeValue, typeName } from '#internal/lib/types.js';

const convert = (type: Parameters<typeof parseFactType>[0], value: unknown): unknown =>
    toRuntimeValue(parseFactType(type), value, message => {
        throw new TypeError(message);
    });

suite('types', () => {
    test('Names every type the way documents write it', () => {
        expect(typeName(parseValueType('timestamp?'))).to.equal('timestamp?');
        expect(typeName(parseValueType('set<integer>'))).to.equal('set<integer>');
        expect(typeName(parseFactType({ fields: {}, nullable: true }))).to.equal('record?');
        expect(typeName(parseFactType({ fields: {}, nullable: false }))).to.equal('record');
    });

    suite('toRuntimeValue', () => {
        test('Keeps scalars', () => {
            expect(convert('string', 'a')).to.equal('a');
            expect(convert('boolean', false)).to.equal(false);
            expect(convert('integer', -3)).to.equal(-3);
            expect(convert('timestamp', 1_700_000_000_000)).to.equal(1_700_000_000_000);
        });

        test('Makes sets of arrays', () => {
            expect(convert('set<string>', ['a', 'b', 'a'])).to.deep.equal(new Set(['a', 'b']));
            expect(convert('set<integer>?', null)).to.equal(null);
        });

        test('Reads every field of a record', () => {
            expect(
                convert(
                    { fields: { views: 'set<string>', expiresAt: 'timestamp?' }, nullable: true },
                    {
                        views: ['body'],
                        expiresAt: null,
                        extra: 1,
                    }
                )
            ).to.deep.equal({ views: new Set(['body']), expiresAt: null });
            expect(convert({ fields: {}, nullable: true }, null)).to.equal(null);
        });

        const refused: readonly (readonly [
            string,
            Parameters<typeof parseFactType>[0],
            unknown,
            string,
        ])[] = [
            [
                'null for a type that is never null',
                'string',
                null,
                "is null, but string isn't nullable",
            ],
            ['a number for a string', 'string', 1, 'must be string, got number 1'],
            ['a string for a boolean', 'boolean', 'true', 'must be boolean, got string "true"'],
            [
                'a float for an integer',
                'integer',
                1.5,
                'must be integer, got 1.5, not a safe integer',
            ],
            [
                'a Date for a timestamp',
                'timestamp',
                new Date(0),
                'must be timestamp, got object "1970-01-01T00:00:00.000Z"',
            ],
            ['a missing value', 'integer?', undefined, 'must be integer?, got missing'],
            [
                'a scalar for a set',
                'set<string>',
                'a',
                'must be an array of strings, got string "a"',
            ],
            [
                'a set of the other type',
                'set<integer>',
                ['1'],
                'must be an array of integers, got an array ["1"]',
            ],
            [
                'an array for a record',
                { fields: {}, nullable: false },
                [],
                'must be an object, got an array []',
            ],
            [
                'a string for a record',
                { fields: {}, nullable: false },
                'a',
                'must be an object, got string "a"',
            ],
            [
                'a record missing a field',
                { fields: { at: 'timestamp' }, nullable: false },
                {},
                'field at must be timestamp, got missing',
            ],
            ['a function', 'string', () => 1, 'must be string, got function'],
        ];
        for (const [what, type, value, message] of refused) {
            test(`Refuses ${what}`, () => {
                expect(() => convert(type, value)).to.throw(TypeError, message);
            });
        }
    });
});
