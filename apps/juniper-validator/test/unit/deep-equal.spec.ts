import type { JsonSchema } from 'juniper';
import { runInNewContext } from 'node:vm';
import { expect } from '@leyman/expect';
import { makeValidator } from 'juniper-validator';
import { suite, test } from 'mocha-chain';
import { importStandalone } from '#test/helpers/standalone.js';

const parse = (json: string): object => JSON.parse(json) as object;

class Point {
    public readonly x: number;

    public constructor(x: number) {
        this.x = x;
    }
}

const nullPrototype = (value: object): object =>
    Object.assign(Object.create(null) as object, value);

/**
 * Pairs of values, and whether they are equal.
 */
const pairs: readonly (readonly [title: string, a: unknown, b: unknown, isEqual: boolean])[] = [
    ['The same keys in another order', { a: 1, b: [2] }, { b: [2], a: 1 }, true],
    ['Another value', { a: 1 }, { a: 2 }, false],
    ['Another key', { a: 1 }, { b: 1 }, false],
    ['More keys', { a: 1 }, { a: 1, b: 1 }, false],
    ['Nested', { a: [{ b: null }] }, { a: [{ b: null }] }, true],
    ['Arrays of other lengths', [1], [1, 1], false],
    ['Arrays of other items', [1, 2], [1, 3], false],
    // eslint-disable-next-line no-sparse-arrays -- The hole is the point
    ['A sparse array', [, 1], [2, 1], false],
    ['An array and an object', [], {}, false],
    ['An object and null', {}, null, false],
    ['A string and a number', '1', 1, false],
    ['NaN', [Number.NaN], [Number.NaN], true],
    ['valueOf keys', { valueOf: 1 }, { valueOf: 1 }, true],
    ['Other valueOf keys', { valueOf: 1 }, { valueOf: 2 }, false],
    ['toString keys', { toString: null }, { toString: null }, true],
    ['constructor keys holding objects', { constructor: {} }, { constructor: {} }, true],
    ['Other constructor keys', { constructor: { a: 1 } }, { constructor: { a: 2 } }, false],
    ['__proto__ keys', parse('{"__proto__":{}}'), parse('{"__proto__":{}}'), true],
    ['A __proto__ key and none', parse('{"__proto__":1}'), { a: 1 }, false],
    ['Objects without a prototype', nullPrototype({ a: 1 }), { a: 1 }, true],
    ['Objects from another realm', runInNewContext('({ a: 1 })'), { a: 1 }, true],
    ['Dates of the same time', new Date(1), new Date(1), true],
    ['Dates of other times', new Date(1), new Date(2), false],
    ['The same regular expression', /a/v, /a/v, true],
    ['Regular expressions of other flags', /a/v, /a/iv, false],
    ['Instances of a class', new Point(1), new Point(1), true],
    ['Instances holding other values', new Point(1), new Point(2), false],
    ['An instance and an object', new Point(1), { x: 1 }, false],
];

suite('Equality of values', () => {
    const schemas = { unique: { type: 'array', uniqueItems: true } } as const;

    for (const [title, a, b, isEqual] of pairs) {
        test(title, async () => {
            const runtime = makeValidator(schemas.unique);
            const { unique } = await importStandalone({ schemas });
            for (const items of [
                [a, b],
                [b, a],
            ]) {
                expect(runtime.is(items)).to.equal(!isEqual);
                expect(unique!.is(items)).to.equal(!isEqual);
            }
        });
    }

    test('const and enum compare objects the same way', async () => {
        const value = parse('{"constructor":{"a":1},"toString":1,"valueOf":1}');
        const documents: Record<string, JsonSchema<unknown>> = {
            constant: { const: value },
            listed: { enum: ['a', value] },
        };
        const generated = await importStandalone({ schemas: documents, ajv: { loopEnum: 2 } });
        for (const [name, document] of Object.entries(documents)) {
            for (const validator of [
                makeValidator(document),
                makeValidator(document, { loopEnum: 2 }),
                generated[name]!,
            ]) {
                expect(validator.is(structuredClone(value)), name).to.equal(true);
                expect(validator.is({ ...value, valueOf: 2 }), name).to.equal(false);
                expect(validator.is({ valueOf: 1 }), name).to.equal(false);
            }
        }
    });
});
