import { expect } from '@leyman/expect';
import { suite, test } from 'mocha-chain';
import { checkValue, parseFactType, parseValueType, typeName } from '#internal/lib/types.js';

const convert = (type: Parameters<typeof parseFactType>[0], value: unknown): unknown =>
    checkValue(parseFactType(type), value, message => {
        throw new TypeError(message);
    }).value;

suite('types', () => {
    test('Names every type the way documents write it', () => {
        expect(typeName(parseValueType('timestamp?'))).to.equal('timestamp?');
        expect(typeName(parseValueType('set<integer>'))).to.equal('set<integer>');
        expect(typeName(parseFactType({ fields: {}, nullable: true }))).to.equal('record?');
        expect(typeName(parseFactType({ fields: {}, nullable: false }))).to.equal('record');
    });

    suite('checkValue', () => {
        test('Keeps a string whose surrogates are paired', () => {
            expect(convert('string', 'a\u{1F600}')).to.equal('a\u{1F600}');
        });

        test('Keeps scalars', () => {
            expect(convert('string', 'a')).to.equal('a');
            expect(convert('boolean', false)).to.equal(false);
            expect(convert('integer', -3)).to.equal(-3);
            expect(convert('timestamp', 1_700_000_000_000)).to.equal(1_700_000_000_000);
        });

        test('Copies a Date from the time rules read, even from a subclass that holds another', () => {
            class Shifted extends Date {
                public override getTime(): number {
                    return 900;
                }
            }
            const checked = checkValue(parseValueType('timestamp'), new Shifted(0), message => {
                throw new TypeError(message);
            });
            expect(checked.value).to.equal(900);
            expect(Date.prototype.getTime.call(checked.raw)).to.equal(900);
        });

        test('Reads a Date as its epoch milliseconds, and a safe bigint as a number, keeping each as handed in', () => {
            const date = new Date(1_700_000_000_000);
            const checked = checkValue(parseValueType('timestamp'), date, message => {
                throw new TypeError(message);
            });
            expect(checked.value).to.equal(1_700_000_000_000);
            // The gate's own copy: setting the caller's Date later changes nothing
            expect(checked.raw).to.deep.equal(date);
            expect(checked.raw).not.to.equal(date);
            date.setTime(0);
            expect(checked.raw).to.deep.equal(new Date(1_700_000_000_000));
            expect(convert('integer?', -(2n ** 53n) + 1n)).to.equal(-(2 ** 53) + 1);
            expect(convert('integer', 2n ** 53n - 1n)).to.equal(Number.MAX_SAFE_INTEGER);
            // As a driver returns a bigint column of epoch milliseconds
            const time = checkValue(parseValueType('timestamp?'), 1_700_000_000_000n, message => {
                throw new TypeError(message);
            });
            expect(time.value).to.equal(1_700_000_000_000);
            expect(time.raw).to.equal(1_700_000_000_000n);
            expect(convert('set<integer>', [1n, 2, 1])).to.deep.equal(new Set([1, 2]));
            expect(
                checkValue(parseValueType('set<integer>'), [1n, 2], message => {
                    throw new TypeError(message);
                }).raw
            ).to.deep.equal([1n, 2]);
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
            string | RegExp,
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
            ['an invalid Date', 'timestamp', new Date(Number.NaN), 'got an invalid Date'],
            [
                'a Date for an integer',
                'integer',
                new Date(0),
                'must be integer, got Date 1970-01-01T00:00:00.000Z',
            ],
            [
                'a bigint beyond the safe integers',
                'integer',
                2n ** 53n,
                'must be integer, got bigint 9007199254740992, not a safe integer',
            ],
            [
                'a bigint for a timestamp beyond the safe integers',
                'timestamp',
                -(2n ** 53n),
                'must be timestamp, got bigint -9007199254740992, not a safe integer',
            ],
            ['a bigint for a string', 'string', 5n, /must be string, got bigint 5$/v],
            ['a string with a lone surrogate', 'string', 'a\u{D800}', 'must be string, got string'],
            [
                'a set holding a string with a lone surrogate',
                'set<string>',
                ['a', '\u{DC00}'],
                'must be an array of strings, got an array',
            ],
            [
                'a set with a bigint beyond the safe integers',
                'set<integer>',
                [1n, -(2n ** 60n)],
                'must be an array of integers, got an array',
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
            ['a function', 'string', () => 1, /must be string, got function$/v],
        ];
        for (const [what, type, value, message] of refused) {
            test(`Refuses ${what}`, () => {
                expect(() => convert(type, value)).to.throw(TypeError, message);
            });
        }
    });
});
