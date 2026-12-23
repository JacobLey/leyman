import { runInNewContext } from 'node:vm';
import { expect } from '@leyman/expect';
import { suite, test } from 'mocha-chain';
import { stringifyJson } from '#internal/lib/json.js';

class Point {
    public readonly x = 1;
    readonly #secret = 2;

    public sum(): number {
        return this.x + this.#secret;
    }
}

class Sealed {
    readonly #secret = 2;

    public get(): number {
        return this.#secret;
    }
}

const anonymous = Object.defineProperty(new Sealed(), 'constructor', { value: { name: '' } });
const shared = { a: 1 };
const circular: Record<string, unknown> = {};
circular.self = circular;

suite('json', () => {
    suite('Writes what reads back', () => {
        for (const { name, content, expected } of [
            {
                name: 'an undefined property, left out',
                content: { a: undefined, b: 1 },
                expected: { b: 1 },
            },
            { name: 'null', content: { a: null }, expected: { a: null } },
            {
                name: 'an instance with fields',
                content: { a: new Point() },
                expected: { a: { x: 1 } },
            },
            {
                name: 'an instance with fields as the content',
                content: new Point(),
                expected: { x: 1 },
            },
            {
                name: 'a Date',
                content: { a: new Date(0) },
                expected: { a: '1970-01-01T00:00:00.000Z' },
            },
            {
                name: 'an instance with toJSON',
                content: [Object.assign(new Map(), { toJSON: () => ['a'] })],
                expected: [['a']],
            },
            {
                name: 'an object without a prototype',
                content: { a: Object.assign(Object.create(null) as object, { b: 1 }) },
                expected: { a: { b: 1 } },
            },
            {
                name: 'an empty object without a prototype',
                content: { a: Object.create(null) as unknown },
                expected: { a: {} },
            },
            {
                name: 'an empty object of another realm',
                content: { a: runInNewContext('({})') as unknown },
                expected: { a: {} },
            },
            {
                name: 'a property with a symbol as its key',
                content: { [Symbol('kind')]: 1, a: 1 },
                expected: { a: 1 },
            },
            {
                name: 'an object found twice',
                content: [shared, shared],
                expected: [{ a: 1 }, { a: 1 }],
            },
            {
                name: 'boxed primitives',
                content: [new Object(1), new Object(true), new Object('a')],
                expected: [1, true, 'a'],
            },
        ]) {
            test(name, () => {
                expect(JSON.parse(stringifyJson(content, 'file.json'))).to.deep.equal(expected);
            });
        }
    });

    suite('Refuses what is lost, naming where it is', () => {
        for (const { content, at, what } of [
            { content: { a: { b: Number.NaN } }, at: 'content.a.b', what: 'NaN' },
            { content: [Number.NEGATIVE_INFINITY], at: 'content[0]', what: '-Infinity' },
            { content: [new Date(0), new Object(Number.NaN)], at: 'content[1]', what: 'NaN' },
            { content: { list: [1, undefined] }, at: 'content.list[1]', what: 'undefined' },
            // eslint-disable-next-line no-sparse-arrays -- a hole is written as null too
            { content: [1, , 2], at: 'content[1]', what: 'undefined' },
            {
                content: { 'a-b': new Map([[1, 2]]) },
                at: 'content["a-b"]',
                what: 'an instance of Map',
            },
            { content: new Set(), at: 'content', what: 'an instance of Set' },
            { content: { a: new Blob([]) }, at: 'content.a', what: 'an instance of Blob' },
            { content: { a: Promise.resolve(1) }, at: 'content.a', what: 'an instance of Promise' },
            { content: { a: /b/v }, at: 'content.a', what: 'an instance of RegExp' },
            {
                content: { a: new Headers({ b: 'c' }) },
                at: 'content.a',
                what: 'an instance of Headers',
            },
            { content: { a: new Sealed() }, at: 'content.a', what: 'an instance of Sealed' },
            { content: [anonymous], at: 'content[0]', what: 'an instance of a class' },
            {
                content: Object.assign(new Error('a'), { code: 'E' }),
                at: 'content',
                what: 'an instance of Error',
            },
            {
                content: Object.assign(new Map(), { size2: 1 }),
                at: 'content',
                what: 'an instance of Map',
            },
            {
                content: { a: new Uint16Array(2) },
                at: 'content.a',
                what: 'an instance of Uint16Array',
            },
            { content: { a: () => 1 }, at: 'content.a', what: 'a function' },
            { content: { a: Symbol('b') }, at: 'content.a', what: 'a symbol' },
            { content: { a: 1n }, at: 'content.a', what: 'a bigint' },
            // What the types don't allow
            { content: undefined as never, at: 'content', what: 'undefined' },
        ]) {
            test(`${what} at ${at}`, () => {
                expect(() => stringifyJson(content, '/a/file.json')).to.throw(
                    TypeError,
                    `JSON would lose ${at}, which is ${what}, in the content of /a/file.json. Convert it to what the file should hold, or pass \`JSON.stringify(...)\` as the content to write it regardless`
                );
            });
        }

        test('Where an object is found the second time', () => {
            const found = { a: 1 };
            const content = {
                first: found,
                second: {
                    toJSON: () => {
                        found.a = Number.NaN;
                        return { inner: found };
                    },
                },
            };

            expect(() => stringifyJson(content, 'file.json')).to.throw('content.second.inner.a');
        });

        test('A circular object, as JSON.stringify does', () => {
            expect(() => stringifyJson(circular, 'file.json')).to.throw(TypeError, 'circular');
        });
    });
});
