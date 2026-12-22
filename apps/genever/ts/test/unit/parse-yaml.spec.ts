import type { GeneverError } from 'genever';
import { YAMLError } from 'yaml';
import { assert, expect } from '@leyman/expect';
import {
    GeneverInvalidSchemaError,
    GeneverUnsupportedError,
    parseYaml,
    parseYamlDocument,
    yamlToJson,
} from 'genever';
import { suite, test } from 'mocha-chain';
import { expectGenerated } from '#test/lib/expect-generated.js';

/**
 * Expect parsing YAML to throw an error of a class, at a pointer.
 *
 * @param text - YAML source
 * @param errorClass - the error it throws
 * @param message - what the error says, before its pointer
 * @param pointer - JSON Pointer to the problem
 */
const expectError = (
    text: string,
    errorClass: typeof GeneverInvalidSchemaError,
    message: string,
    pointer: string
): void => {
    // eslint-disable-next-line @typescript-eslint/no-confusing-void-expression -- Chai's `assert.throws` returns the error it caught, though its type says `void`
    const error = assert.throws(() => parseYaml(text)) as unknown as GeneverError;
    expect(error).to.be.instanceOf(errorClass);
    expect(error).to.include({ message: `${message} (at ${pointer})`, pointer });
};

const notRecursive = 'YAML alias contains itself, but only a schema can be recursive';

suite('parseYaml', () => {
    test('parses YAML', () => {
        expect(parseYaml('type: array\nitems: { type: string }\n')).to.deep.equal({
            type: 'array',
            items: { type: 'string' },
        });
    });

    test('parses JSON', () => {
        expect(parseYaml('{ "type": "string", "enum": ["on"] }')).to.deep.equal({
            type: 'string',
            enum: ['on'],
        });
    });

    test('a recursive alias becomes a $ref', () => {
        expectGenerated(
            parseYaml(
                '&node\ntype: object\nproperties:\n  children: { type: array, items: *node }\n'
            ),
            { Schema: '{ children?: Schema[] }' }
        );
    });

    test('a recursive alias becomes a $ref, percent-encoded', () => {
        expect(parseYaml("$defs:\n  'a#%~': &n { items: *n }\n")).to.deep.equal({
            $defs: { 'a#%~': { items: { $ref: '#/$defs/a%23%25~0' } } },
        });
    });

    test('keeps nulls, of keywords and of keywords of schemas', () => {
        expect(parseYaml('const: null\nproperties: null\nallOf: null\n')).to.deep.equal({
            const: null,
            properties: null,
            allOf: null,
        });
    });

    test('a draft 7 anchor is not a resource', () => {
        expect(
            parseYaml("$defs:\n  node: &n\n    $id: '#node'\n    properties:\n      next: *n\n")
        ).to.deep.equal({
            $defs: {
                node: { $id: '#node', properties: { next: { $ref: '#/$defs/node' } } },
            },
        });
    });

    test('a collection of schemas aliased again, not inside itself', () => {
        expect(
            parseYaml(
                '$defs:\n  a:\n    properties: &p\n      x: { type: string }\n  b:\n    properties: *p\n'
            )
        ).to.deep.equal({
            $defs: {
                a: { properties: { x: { type: 'string' } } },
                b: { properties: { x: { type: 'string' } } },
            },
        });
    });

    suite('a recursive alias that is not a schema', () => {
        test('an item of a keyword that is not a schema', () => {
            expectError(
                '&s\ntype: object\nexamples:\n  - *s\n',
                GeneverInvalidSchemaError,
                notRecursive,
                '#/examples/0'
            );
        });

        test("under a schema keyword of a document's extension", () => {
            expectError(
                "openapi: 3.1.0\ninfo: { title: a, version: '1' }\nx-ext: &x\n  items: *x\n",
                GeneverInvalidSchemaError,
                notRecursive,
                '#/x-ext/items'
            );
        });

        test('a document, under a schema keyword of its own', () => {
            expectError(
                "&d\nopenapi: 3.1.0\ninfo: { title: a, version: '1' }\nnot: *d\n",
                GeneverInvalidSchemaError,
                notRecursive,
                '#/not'
            );
        });
    });

    test('a recursive alias with an $id in between is reported where the alias is', () => {
        expectError(
            '$defs:\n  a: &a\n    $id: https://example.test/a\n    items:\n      $defs:\n        b:\n          $id: https://example.test/b\n          items: *a\n',
            GeneverUnsupportedError,
            'YAML alias contains itself, with an $id in between',
            '#/$defs/a/items/$defs/b/items'
        );
    });

    test('rejects aliases of aliases that multiply without end', () => {
        const levels = Array.from({ length: 8 }, (_, i) => {
            const aliases = Array.from({ length: 9 }, () => `*a${i}`).join(', ');
            return `  a${i + 1}: &a${i + 1} { anyOf: [${aliases}] }\n`;
        });
        expectError(
            `$defs:\n  a0: &a0 { type: string }\n${levels.join('')}`,
            GeneverUnsupportedError,
            "YAML can't be expanded into JSON",
            '#'
        );
    });

    test('errors at a node have its code and line positions', () => {
        for (const [text, code, linePos] of [
            [
                'type: object\nproperties:\n  a: *b\n',
                'BAD_ALIAS',
                [
                    { line: 3, col: 6 },
                    { line: 3, col: 8 },
                ],
            ],
            [
                'properties: &p\n  a: { type: string }\n  <<: *p\n',
                'BAD_ALIAS',
                [
                    { line: 3, col: 7 },
                    { line: 3, col: 9 },
                ],
            ],
            [
                'a: { <<: 1 }\n',
                'BAD_COLLECTION_TYPE',
                [
                    { line: 1, col: 10 },
                    { line: 1, col: 11 },
                ],
            ],
        ] as const) {
            // eslint-disable-next-line @typescript-eslint/no-confusing-void-expression -- Chai's `assert.throws` returns the error it caught, though its type says `void`
            const error = assert.throws(() => parseYaml(text)) as unknown;
            expect(error, text).to.be.instanceOf(YAMLError);
            expect(error, text).to.deep.include({ code, linePos });
        }
    });

    test("rejects what JSON can't hold", () => {
        expect(() => parseYaml('a: 1\na: 2\n')).to.throw(YAMLError);
        expect(() => parseYaml('const: .inf\n')).to.throw(GeneverInvalidSchemaError);
    });

    test('rejects an alias with no anchor before it', () => {
        for (const [text, start, line] of [
            ['type: object\nproperties:\n  a: *b\n', 30, 3],
            ['$defs:\n  a: *b\n  b: &b { type: string }\n', 12, 2],
        ] as const) {
            expect(() => parseYaml(text))
                .to.throw(
                    YAMLError,
                    `Alias *b has no anchor &b before it at line ${line}, column 6`
                )
                .with.property('pos')
                .that.deep.equals([start, start + 2]);
        }
    });

    test('rejects a merge key that merges a map into itself', () => {
        for (const [text, name, start, line, column] of [
            ['properties: &p\n  a: { type: string }\n  <<: *p\n', 'p', 43, 3, 7],
            ['a: &a\n  b: { <<: [{ c: 1 }, *a] }\n', 'a', 28, 2, 23],
        ] as const) {
            expect(() => parseYaml(text))
                .to.throw(
                    YAMLError,
                    `Merge key's alias *${name} is inside the map &${name} it merges at line ${line}, column ${column}`
                )
                .with.property('pos')
                .that.deep.equals([start, start + 2]);
        }
    });

    test('rejects a merge key of anything but maps', () => {
        for (const [text, start, length, line, column] of [
            ['a: { <<: 1 }\n', 9, 1, 1, 10],
            ['a: { <<: [{ b: 1 }, 2] }\n', 20, 1, 1, 21],
            ['a: { <<: [[{ b: 1 }]] }\n', 10, 10, 1, 11],
            ['n: &n 1\na: { <<: *n }\n', 17, 2, 2, 10],
            ['n: &n 1\na: { <<: [*n] }\n', 18, 2, 2, 11],
            ['s: &s [1]\na: { <<: *s }\n', 7, 1, 1, 8],
            ['? <<\n', 2, 2, 1, 3],
        ] as const) {
            expect(() => parseYaml(text), text)
                .to.throw(
                    YAMLError,
                    `Merge key can only merge a map or a sequence of maps at line ${line}, column ${column}`
                )
                .with.property('pos')
                .that.deep.equals([start, start + length]);
        }
    });

    test('rejects a merge key of a null, at the empty value', () => {
        expect(() => parseYaml('a: { <<: }\n')).to.throw(YAMLError, 'Merge key can only merge');
        expect(() => parseYaml('a:\n  <<:\n')).to.throw(YAMLError, 'Merge key can only merge');
    });

    test('rejects a merge key whose alias has no anchor, as that', () => {
        for (const text of ['a: { <<: *x }\n', 'a: { <<: [*x] }\n']) {
            expect(() => parseYaml(text), text).to.throw(
                YAMLError,
                'Alias *x has no anchor &x before it'
            );
        }
    });

    test('rejects a merge key of a sequence holding the map it merges', () => {
        expect(() => parseYaml('a: &a [{ <<: *a }]\n')).to.throw(
            YAMLError,
            "Merge key's alias *a is inside the map &a it merges"
        );
        expect(() => parseYaml('a: &a { b: &s [*a], <<: *s }\n')).to.throw(
            YAMLError,
            "Merge key's alias *a is inside the map &a it merges"
        );
    });

    test('merges a sequence, an alias of one, and aliases in one', () => {
        expect(
            parseYaml(
                'm: &m { b: 1 }\ns: &s [*m, { c: 2 }]\nd: { <<: *s }\ne: { <<: [*m, { f: 3 }] }\ng: { <<: [] }\n'
            )
        ).to.deep.equal({
            m: { b: 1 },
            s: [{ b: 1 }, { c: 2 }],
            d: { b: 1, c: 2 },
            e: { b: 1, f: 3 },
            g: {},
        });
    });

    test('merges an earlier map, and keeps a quoted "<<" key', () => {
        expect(parseYaml('a: &a { b: 1 }\nc: { <<: *a }\nd: { "<<": 2 }\n')).to.deep.equal({
            a: { b: 1 },
            c: { b: 1 },
            d: { '<<': 2 },
        });
    });
});

suite('parseYamlDocument and yamlToJson', () => {
    test('Together are parseYaml', () => {
        const text = 'a: &a { b: 1 }\nc: { <<: *a }\n';

        expect(yamlToJson(parseYamlDocument(text))).to.deep.equal(parseYaml(text));
    });

    test('The document has where each node is', () => {
        const text = 'type: string\n';
        const { contents } = parseYamlDocument(text);

        expect(contents?.range?.[0]).to.equal(0);
    });

    test('Syntax errors are from parseYamlDocument', () => {
        expect(() => parseYamlDocument('a: 1\na: 2\n')).to.throw(YAMLError);
    });

    test('Values JSON does not have are from yamlToJson', () => {
        const document = parseYamlDocument('const: .inf\n');

        expect(() => yamlToJson(document)).to.throw(GeneverInvalidSchemaError);
    });
});
