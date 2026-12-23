import type { KeywordCxt } from 'ajv/dist/2020.js';
import type { Context } from 'mocha';
import type * as juniper from 'juniper';
import type { JsonSchema } from 'juniper';
import type {
    AjvError,
    AjvValidate,
    JuniperValidator,
    StandaloneType,
} from 'juniper-validator/standalone';
// @ts-expect-error - A module that doesn't exist, as a wrong `typesFrom` names
import type * as missingModule from './missing-module.js';
import { execFile } from 'node:child_process';
import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { _ } from 'ajv/dist/2020.js';
import { useFunc } from 'ajv/dist/compile/util.js';
import quoteModule from 'ajv/dist/runtime/quote.js';
import { expectTypeOf } from 'expect-type';
import { expect } from '@leyman/expect';
import { defaultImport } from 'default-import';
import {
    arraySchema,
    defineRecursive,
    enumSchema,
    numberSchema,
    objectSchema,
    stringSchema,
} from 'juniper';
import { makeValidator, standaloneModule } from 'juniper-validator';
import { idnFormats } from 'juniper-validator/idn';
import { formats, fromStandalone } from 'juniper-validator/standalone';
import { suite, test } from 'mocha-chain';
import { replacedValues } from '#test/helpers/replaced-values.js';
import { importStandalone } from '#test/helpers/standalone.js';

const quote = defaultImport(quoteModule);

const user = objectSchema({
    properties: {
        id: numberSchema().type('integer'),
        name: stringSchema().minLength(1),
        email: stringSchema().format('email'),
        at: stringSchema().format('date-time'),
        tags: arraySchema(stringSchema().maxLength(3)).uniqueItems(true),
        role: enumSchema({ enum: ['admin', 'user'] as const }),
    },
    required: ['id', 'name'],
    additionalProperties: false,
});

interface Tree {
    children: Tree[];
    value: number;
}
const tree = defineRecursive<Tree>('Tree', self =>
    objectSchema({
        properties: { value: numberSchema(), children: arraySchema(self) },
        required: ['value', 'children'],
    })
);

const pet = objectSchema().oneOf(
    [
        objectSchema({
            properties: { kind: enumSchema({ enum: ['a'] as const }) },
            required: ['kind'],
        }),
        objectSchema({
            properties: { kind: enumSchema({ enum: ['b'] as const }), b: numberSchema() },
            required: ['kind', 'b'],
        }),
    ],
    { discriminator: 'kind' }
);

const unevaluated = objectSchema({ properties: { a: numberSchema() } })
    .allOf(objectSchema({ properties: { b: numberSchema() } }))
    .unevaluatedProperties(false);

const invalidUsers: readonly unknown[] = [
    null,
    {},
    { id: 1.5, name: '' },
    { id: 1, name: 'Ada', email: 'nope', at: 'yesterday', tags: ['a', 'a', 'long'], extra: 1 },
    { id: 1, name: 'Ada', role: 'owner' },
];

/**
 * Error thrown by `fn`.
 *
 * @param fn - function that throws
 * @returns what it threw
 * @throws {Error} when it doesn't throw
 */
const thrown = (fn: () => void): unknown => {
    try {
        fn();
    } catch (error) {
        return error;
    }
    throw new Error('Did not throw');
};

suite('standaloneModule', () => {
    suite('Matches makeValidator', () => {
        for (const isAllErrors of [false, true]) {
            test(`Same results and issues, with allErrors: ${isAllErrors}`, async () => {
                const { user: prebuilt } = await importStandalone({
                    schemas: { user },
                    ajv: { allErrors: isAllErrors },
                });
                const runtime = makeValidator(user, { allErrors: isAllErrors });
                for (const value of [...invalidUsers, { id: 1, name: 'Ada' }]) {
                    expect(prebuilt!.is(value)).to.equal(runtime.is(value));
                    expect(prebuilt!.validate(value)).to.deep.equal(runtime.validate(value));
                }
            });
        }

        test('Same assert message and cause', async () => {
            const { user: prebuilt } = await importStandalone({
                schemas: { user },
                ajv: { allErrors: true },
            });
            // Plain functions, as the narrowing isn't the point here
            const runtimeAssert: (x: unknown) => void = makeValidator(user, {
                allErrors: true,
            }).assert;
            const prebuiltAssert: (x: unknown) => void = prebuilt!.assert;
            for (const value of invalidUsers) {
                const expected = thrown(() => {
                    runtimeAssert(value);
                }) as Error;
                const actual = thrown(() => {
                    prebuiltAssert(value);
                }) as Error;
                expect(actual.message).to.equal(expected.message);
                expect(actual.cause).to.deep.equal(expected.cause);
            }
        });

        test('assert passes a valid value', async () => {
            const { user: prebuilt } = await importStandalone({ schemas: { user } });
            const prebuiltAssert: (x: unknown) => void = prebuilt!.assert;
            expect(() => {
                prebuiltAssert({ id: 1, name: 'Ada' });
            }).not.to.throw();
        });

        test('Issue paths of missing and extra properties', async () => {
            const { closed } = await importStandalone({
                schemas: { closed: user },
                ajv: { allErrors: true },
            });
            expect(
                closed!.validate({ id: 1, extra: 1, 'a/b': 2 }).issues!.map(issue => issue.path)
            ).to.deep.equal([['name'], ['extra'], ['a/b']]);
        });

        test('Falls back to keyword when Ajv omits messages', async () => {
            const { quiet } = await importStandalone({
                schemas: { quiet: numberSchema() },
                ajv: { messages: false },
            });
            expect(quiet!.validate('5').issues!.map(issue => issue.message)).to.deep.equal([
                'must pass "type" keyword validation',
            ]);
        });
    });

    suite('Schemas', () => {
        test('Discriminated oneOf', async () => {
            const { pet: validator } = await importStandalone({ schemas: { pet } });
            expect(validator!.is({ kind: 'a' })).to.equal(true);
            expect(validator!.is({ kind: 'b', b: 1 })).to.equal(true);
            expect(validator!.is({ kind: 'b' })).to.equal(false);
            expect(validator!.is({ kind: 'c' })).to.equal(false);
        });

        test('Recursive schemas', async () => {
            const { tree: validator } = await importStandalone({ schemas: { tree } });
            expect(validator!.is({ value: 1, children: [{ value: 2, children: [] }] })).to.equal(
                true
            );
            expect(
                validator!
                    .validate({ value: 1, children: [{ value: 'x', children: [] }] })
                    .issues!.map(issue => issue.path)
            ).to.deep.equal([['children', 0, 'value']]);
        });

        test('unevaluatedProperties', async () => {
            const { closed } = await importStandalone({ schemas: { closed: unevaluated } });
            expect(closed!.is({ a: 1, b: 2 })).to.equal(true);
            expect(
                closed!.validate({ a: 1, b: 2, c: 3 }).issues!.map(issue => issue.path)
            ).to.deep.equal([['c']]);
        });

        test('Several schemas in one module, sharing nothing by accident', async () => {
            const { a, b } = await importStandalone({
                schemas: { b: stringSchema(), a: numberSchema() },
            });
            expect(a!.is(1)).to.equal(true);
            expect(a!.is('1')).to.equal(false);
            expect(b!.is('1')).to.equal(true);
            expect(b!.is(1)).to.equal(false);
        });

        test('Juniper metadata', async () => {
            const { annotated } = await importStandalone({
                schemas: { annotated: numberSchema().metadata('x-owner', 'me') },
            });
            expect(annotated!.is(1)).to.equal(true);
        });

        test('A plain JSON Schema is still strict, even beside Juniper metadata of the same name', () => {
            expect(() =>
                standaloneModule({
                    schemas: {
                        plain: { type: 'number', 'x-owner': 1 },
                        annotated: numberSchema().metadata('x-owner', 'me'),
                    },
                })
            ).to.throw('strict mode: unknown keyword: "x-owner"');
        });

        test('A schema keeps an $id of its own', async () => {
            const { identified } = await importStandalone({
                schemas: {
                    identified: {
                        $id: 'https://example.com/identified',
                        type: 'string',
                    },
                },
            });
            expect(identified!.is('x')).to.equal(true);
            expect(
                identified!['~standard'].jsonSchema.input({ target: 'draft-2020-12' })
            ).to.deep.equal({ $id: 'https://example.com/identified', type: 'string' });
        });

        test('A $ref to another key fails as it does for makeValidator', () => {
            const expected = thrown(() => makeValidator({ $ref: 'b' })) as Error;
            expect(
                (
                    thrown(() =>
                        standaloneModule({ schemas: { a: { $ref: 'b' }, b: { type: 'string' } } })
                    ) as Error
                ).message
            )
                .to.equal(expected.message)
                .and.to.equal("can't resolve reference b from id #");
        });

        test("A $ref to another key's $id fails as it does for makeValidator", () => {
            expect(() =>
                standaloneModule({
                    schemas: {
                        a: { $ref: 'https://example.com/b' },
                        b: { $id: 'https://example.com/b', type: 'string' },
                    },
                })
            ).to.throw("can't resolve reference https://example.com/b from id #");
        });

        test('Keys may share an $id', async () => {
            const { a, b } = await importStandalone({
                schemas: {
                    a: { $id: 'https://example.com/shared', type: 'string' },
                    b: { $id: 'https://example.com/shared', type: 'number' },
                },
            });
            expect(a!.is('x')).to.equal(true);
            expect(b!.is(1)).to.equal(true);
            expect(b!.is('x')).to.equal(false);
        });

        test("verbose issues are the same as makeValidator's", async () => {
            const json: JsonSchema<unknown> = {
                type: 'object',
                properties: { a: { type: 'string' } },
            };
            const { verbose } = await importStandalone({
                schemas: { verbose: json },
                ajv: { verbose: true, allErrors: true },
            });
            const runtime = makeValidator(json, { verbose: true, allErrors: true });
            for (const value of [1, { a: 1 }]) {
                expect(verbose!.validate(value)).to.deep.equal(runtime.validate(value));
            }
        });

        for (const schema of [true, false, null, [], 'string']) {
            test(`Rejects ${JSON.stringify(schema)} as a schema`, () => {
                expect(() =>
                    standaloneModule({
                        schemas: { flag: schema as unknown as JsonSchema<unknown> },
                    })
                ).to.throw(
                    'Schema "flag" isn\'t a JSON Schema object: standaloneModule only takes objects (not boolean schemas)'
                );
            });
        }

        test('Rejects an $id holding */, which would end the comment Ajv writes it into', () => {
            expect(() =>
                standaloneModule({
                    schemas: {
                        injected: { $id: 'https://example.com/*/;globalThis.pwned=1;/*' },
                    },
                })
            ).to.throw(
                'Schema "injected" has an $id holding "*/", which standaloneModule can\'t write into the module ("https://example.com/*/;globalThis.pwned=1;/*"): Ajv writes each $id into a comment of its code, which "*/" would end'
            );
        });

        test('Rejects an $id holding */ anywhere in the schema', () => {
            expect(() =>
                standaloneModule({
                    schemas: {
                        nested: {
                            type: 'object',
                            $defs: { inner: { $id: 'https://example.com/*/', type: 'string' } },
                        },
                    },
                })
            ).to.throw('Schema "nested" has an $id holding "*/"');
        });

        test('Accepts an $id property, and */ elsewhere', async () => {
            const { comment } = await importStandalone({
                schemas: {
                    comment: {
                        $id: 'https://example.com/a*b/c',
                        type: 'object',
                        properties: { $id: { type: 'string' } },
                        description: '*/ is fine here',
                    },
                },
            });
            expect(comment!.is({ $id: 'x' })).to.equal(true);
        });

        test('Rejects an own __proto__ key anywhere in the schema', () => {
            for (const json of [
                '{"const":{"__proto__":1}}',
                '{"enum":[{"__proto__":{"a":1}}]}',
                '{"type":"object","properties":{"x":{"default":{"__proto__":{"a":1}}}}}',
                '{"type":"object","properties":{"__proto__":{"type":"number"}}}',
            ]) {
                expect(() =>
                    standaloneModule({
                        schemas: { proto: JSON.parse(json) as JsonSchema<unknown> },
                    })
                ).to.throw(
                    'Schema "proto" has a "__proto__" key, which standaloneModule can\'t write into the module: Ajv writes values such as a `const` into an object literal, where "__proto__" sets the prototype instead (ajv-validator/ajv#2679)'
                );
            }
        });

        test('Accepts null anywhere in the schema', async () => {
            const { nullable } = await importStandalone({
                schemas: { nullable: { enum: [null, { a: null }], default: null } },
            });
            expect(nullable!.is(null)).to.equal(true);
            expect(nullable!.is({ a: 1 })).to.equal(false);
        });

        test('Accepts "__proto__" as a value', async () => {
            const { proto } = await importStandalone({
                schemas: { proto: { const: '__proto__', description: '__proto__' } },
            });
            expect(proto!.is('__proto__')).to.equal(true);
        });

        test("Accepts the schemas of Ajv's schemas option that pass the checks", async () => {
            const options = {
                schemas: [{ $id: 'https://example.com/name', type: 'string', minLength: 1 }],
            };
            const linked = { $ref: 'https://example.com/name' };
            const { named } = await importStandalone({ schemas: { named: linked }, ajv: options });
            const runtime = makeValidator(linked, options);
            for (const value of ['Ada', '', 1]) {
                expect(named!.validate(value)).to.deep.equal(runtime.validate(value));
            }
        });

        test("Checks the schemas of Ajv's schemas option too", () => {
            const injected = 'https://example.com/x*/;globalThis.pwned=true;/*';
            expect(() =>
                standaloneModule({
                    schemas: { linked: { $ref: injected } },
                    ajv: { inlineRefs: false, schemas: [{ $id: injected, type: 'string' }] },
                })
            ).to.throw('Schema "0" of Ajv\'s `schemas` option has an $id holding "*/"');
            expect(() =>
                standaloneModule({
                    schemas: { linked: { $ref: 'https://example.com/c' } },
                    ajv: {
                        schemas: {
                            c: JSON.parse(
                                '{"$id":"https://example.com/c","const":{"__proto__":1}}'
                            ) as object,
                        },
                    },
                })
            ).to.throw('Schema "c" of Ajv\'s `schemas` option has a "__proto__" key');
        });

        test('Leaves out the schema constants Ajv declares but never reads', () => {
            const recursive = {
                $ref: '#/$defs/node',
                $defs: {
                    node: {
                        type: 'object',
                        properties: { next: { $ref: '#/$defs/node' }, tag: { const: 'a' } },
                    },
                },
            };
            for (const ajv of [
                {},
                { inlineRefs: false },
                { code: { es5: true, lines: true } },
            ] as const) {
                const { js } = standaloneModule({
                    schemas: {
                        recursive,
                        named: objectSchema({
                            properties: { id: numberSchema(), name: stringSchema().minLength(1) },
                            required: ['id'],
                        }),
                    },
                    ajv,
                });
                expect(js).not.to.match(/(?:const|var) schema\d+ = /v);
            }
        });

        test('Keeps the schema constants Ajv reads, with the same issues as makeValidator', async () => {
            const options = { verbose: true, allErrors: true };
            const schema = {
                type: 'object',
                properties: { point: { const: { x: 1 } }, name: { type: 'string' } },
            } as const;
            const { js } = standaloneModule({ schemas: { schema }, ajv: options });
            expect(js).to.match(/const schema\d+ = /v);
            const { schema: prebuilt } = await importStandalone({
                schemas: { schema },
                ajv: options,
            });
            const runtime = makeValidator(schema, options);
            for (const value of [{ point: { x: 2 }, name: 1 }, { point: { x: 1 } }]) {
                expect(prebuilt!.validate(value)).to.deep.equal(runtime.validate(value));
            }
        });

        test('Strict mode errors keep their hints', () => {
            expect(() =>
                standaloneModule({ schemas: { host: stringSchema().format('idn-hostname') } })
            ).to.throw('then `standaloneModule({ schemas, ajv: { formats: idnFormats } })`.');
        });

        test('An $async schema is not supported', () => {
            expect(() =>
                standaloneModule({
                    schemas: { later: { $async: true, type: 'number' } },
                })
            ).to.throw(
                Error,
                "juniper-validator doesn't support `$async` schemas: Ajv validates one asynchronously, returning a Promise, but a JuniperValidator's `is`, `assert` and `validate` return their result as they're called"
            );
        });

        test("Code needing a runtime helper of Ajv's that generated code can't import is not supported", () => {
            // The length of the string as JSON, quoted and escaped
            const maxJsonLength = {
                keyword: 'maxJsonLength',
                type: 'string',
                schemaType: 'number',
                code: (cxt: KeywordCxt) => {
                    cxt.fail(
                        _`${useFunc(cxt.gen, quote)}(${cxt.data}).length > ${cxt.schema as number}`
                    );
                },
            } as const;
            const json = { type: 'string', maxJsonLength: 4 } as const;
            const runtime = makeValidator(json, { keywords: [maxJsonLength] });
            expect(runtime.is('ab')).to.equal(true);
            expect(runtime.is('a\n')).to.equal(false);
            expect(() =>
                standaloneModule({ schemas: { short: json }, ajv: { keywords: [maxJsonLength] } })
            ).to.throw(
                "standaloneModule doesn't support these schemas: Ajv's code for them needs `require(\"ajv/dist/runtime/quote\").default`, which generated code can't import"
            );
        });
    });

    suite('Standard JSON Schema', () => {
        test('A Juniper schema gives its own draft 2020-12 JSON', async () => {
            const { user: prebuilt } = await importStandalone({ schemas: { user } });
            expect(
                prebuilt!['~standard'].jsonSchema.input({ target: 'draft-2020-12' })
            ).to.deep.equal(user['~standard'].jsonSchema.input({ target: 'draft-2020-12' }));
            expect(
                prebuilt!['~standard'].jsonSchema.output({ target: 'draft-2020-12' })
            ).to.deep.equal(user['~standard'].jsonSchema.input({ target: 'draft-2020-12' }));
        });

        test('A plain JSON Schema gives itself', async () => {
            const json = {
                type: 'object',
                properties: { a: { type: 'number' }, 'b-c': { const: 'x"y' } },
            } as JsonSchema<object>;
            const { plain } = await importStandalone({ schemas: { plain: json } });
            const given = plain!['~standard'].jsonSchema.input({ target: 'draft-2020-12' });
            expect(JSON.stringify(given)).to.equal(JSON.stringify(json));
        });

        test('Other targets are not supported', async () => {
            const { user: prebuilt } = await importStandalone({ schemas: { user } });
            expect(() => prebuilt!['~standard'].jsonSchema.input({ target: 'draft-07' })).to.throw(
                Error,
                'JSON Schema target: "draft-07" not supported'
            );
        });
    });

    suite('Determinism', () => {
        test('The same output whatever order the keys were inserted in', () => {
            const forwards = standaloneModule({
                schemas: { pet, tree, unevaluated, user },
                typesFrom: './schemas.js',
            });
            const backwards = standaloneModule({
                schemas: { user, unevaluated, tree, pet },
                typesFrom: './schemas.js',
            });
            expect(backwards).to.deep.equal(forwards);
        });
    });

    suite('Export names', () => {
        for (const key of ['', '1a', 'a-b', 'a b', 'default', 'class', 'await', 'eval']) {
            test(`Rejects ${JSON.stringify(key)}`, () => {
                expect(() => standaloneModule({ schemas: { [key]: numberSchema() } })).to.throw(
                    `Schema key ${JSON.stringify(key)} can't name an export: each key becomes a named export of the module, so it must be a JavaScript identifier and not a reserved word`
                );
            });
        }

        test('Rejects every reserved word', () => {
            // https://tc39.es/ecma262/#sec-keywords-and-reserved-words, as strict mode code reserves them
            for (const key of [
                'arguments',
                'await',
                'break',
                'case',
                'catch',
                'class',
                'const',
                'continue',
                'debugger',
                'default',
                'delete',
                'do',
                'else',
                'enum',
                'eval',
                'export',
                'extends',
                'false',
                'finally',
                'for',
                'function',
                'if',
                'implements',
                'import',
                'in',
                'instanceof',
                'interface',
                'let',
                'new',
                'null',
                'package',
                'private',
                'protected',
                'public',
                'return',
                'static',
                'super',
                'switch',
                'this',
                'throw',
                'true',
                'try',
                'typeof',
                'var',
                'void',
                'while',
                'with',
                'yield',
            ]) {
                expect(
                    () => standaloneModule({ schemas: { [key]: numberSchema() } }),
                    key
                ).to.throw(`Schema key ${JSON.stringify(key)} can't name an export`);
            }
        });

        test('Rejects __proto__', () => {
            expect(() =>
                standaloneModule({
                    schemas: JSON.parse('{"__proto__":{"type":"number"}}') as Record<
                        string,
                        JsonSchema<number>
                    >,
                })
            ).to.throw(
                'Schema key "__proto__" can\'t name an export: an object literal, and most code reading one, takes `__proto__` for the prototype rather than a property'
            );
        });

        test("Accepts names of globals Ajv's code reads, and of the module's own bindings", async () => {
            const schema = objectSchema({
                properties: {
                    a: stringSchema().pattern('^a').minLength(1),
                    n: numberSchema().multipleOf(0.1),
                    i: numberSchema().type('integer'),
                    l: arraySchema(stringSchema()).uniqueItems(true),
                    d: stringSchema().format('date-time'),
                },
                required: ['a'],
            });
            const keys = [
                'Array',
                'JSON',
                'Object',
                'RegExp',
                'isFinite',
                'isNaN',
                'parseInt',
                'formats',
                'juniperExport0',
                'juniperStandalone',
                'module',
            ];
            const validators = await importStandalone({
                schemas: Object.fromEntries(keys.map(key => [key, schema])),
                ajv: { coerceTypes: true, allErrors: true },
            });
            const runtime = makeValidator(schema, { coerceTypes: true, allErrors: true });
            const values = [
                {},
                { a: 'a', n: '1.5', i: '2' },
                { a: 'a', n: 'x', i: 1.5 },
                { a: 'a', l: ['x', 'x'], d: 'nope' },
                { a: 'a', n: Infinity },
            ];
            expect(validators).to.have.all.keys(...keys);
            for (const key of keys) {
                for (const value of values) {
                    expect(validators[key]!.validate(structuredClone(value))).to.deep.equal(
                        runtime.validate(structuredClone(value))
                    );
                }
            }
        });

        test('Accepts any identifier', async () => {
            const validators = await importStandalone({
                schemas: { $: numberSchema(), _a1: numberSchema(), café: numberSchema() },
            });
            expect(validators).to.have.all.keys('$', '_a1', 'café');
        });
    });

    test('Coerces the root value as makeValidator does', async () => {
        const options = { coerceTypes: 'array' } as const;
        const schemas = { count: numberSchema(), tags: arraySchema(stringSchema()) };
        const { count, tags } = await importStandalone({ schemas, ajv: options });
        expect(count!.validate('10')).to.deep.equal({ value: 10 });
        expect(tags!.validate('a')).to.deep.equal({ value: ['a'] });
        expect(count!.is('10')).to.equal(false);
        const assert: JuniperValidator<unknown>['assert'] = count!.assert;
        expect(() => {
            assert('10');
        }).to.throw(Error, 'Value only matches schema once coerced');
        expect(makeValidator(schemas.count, options).validate('10')).to.deep.equal({ value: 10 });
    });

    for (const { title, schema, options, json, paths } of replacedValues) {
        test(`Issue paths go on below a value ${title}`, async () => {
            const { replaced } = await importStandalone({
                schemas: { replaced: schema },
                ajv: options,
            });
            const { issues } = replaced!.validate(JSON.parse(json));
            expect(issues!.map(issue => issue.path)).to.deep.equal(paths);
        });
    }

    test('Takes a schema with more values than a function call takes arguments', () => {
        const values = Array.from({ length: 200_000 }, () => 0);
        expect(() =>
            standaloneModule({
                schemas: { listed: { 'x-values': values } },
                ajv: { keywords: ['x-values'] },
            })
        ).not.to.throw();
    });

    suite('Options', () => {
        for (const option of ['esm', 'formats', 'process', 'regExp', 'source'] as const) {
            test(`Rejects code.${option}`, () => {
                expect(() =>
                    standaloneModule({
                        schemas: { user },
                        ajv: { code: { [option]: true } },
                    })
                ).to.throw(`standaloneModule doesn't support Ajv's \`code.${option}\` option`);
            });
        }

        test('Accepts other code options', async () => {
            for (const code of [
                { lines: true, optimize: false },
                { es5: true },
                { es5: true, lines: true },
            ]) {
                // `count` reads none of the schema constants Ajv declares, so they are cut
                const { user: prebuilt, count } = await importStandalone({
                    schemas: { user, count: numberSchema().minimum(0) },
                    ajv: { code },
                });
                expect(prebuilt!.is({ id: 1, name: 'Ada' }), JSON.stringify(code)).to.equal(true);
                expect(count!.is(1), JSON.stringify(code)).to.equal(true);
            }
        });

        test("Leaves out the header of Ajv's code, with or without code.lines", () => {
            for (const hasLines of [false, true]) {
                const { js } = standaloneModule({
                    schemas: { user },
                    ajv: { code: { lines: hasLines } },
                });
                expect(js).not.to.contain('use strict');
                expect(js).not.to.contain('module');
            }
        });

        test('Rejects the $comment option', () => {
            expect(() => standaloneModule({ schemas: { user }, ajv: { $comment: true } })).to.throw(
                "standaloneModule doesn't support Ajv's `$comment` option: Ajv's code for it calls the Ajv instance, which generated code doesn't have"
            );
        });

        test('Rejects keywords with validate or compile functions, naming them', () => {
            expect(() =>
                standaloneModule({
                    schemas: { user },
                    ajv: {
                        keywords: [
                            'x-plain',
                            {
                                keyword: 'even',
                                validate: (_schema: unknown, data: number) => data % 2 === 0,
                            },
                            { keyword: 'odd', compile: () => (data: number) => data % 2 === 1 },
                            { keyword: 'x-annotation' },
                        ],
                    },
                })
            ).to.throw(
                'standaloneModule can\'t write keywords "even", "odd" into the module: a keyword\'s `validate` or `compile` function runs as the value is validated, so it can\'t be. Define the keyword with `code` or `macro` instead, which run as the module is generated'
            );
        });

        for (const [kind, definition] of [
            [
                'code',
                {
                    keyword: 'even',
                    type: 'number',
                    schemaType: 'boolean',
                    code: (cxt: KeywordCxt) => {
                        cxt.fail(_`${cxt.data} % 2 !== 0`);
                    },
                },
            ],
            ['macro', { keyword: 'even', macro: () => ({ multipleOf: 2 }) }],
            ['annotation', { keyword: 'even' }],
        ] as const) {
            test(`Accepts a keyword defined by ${kind}`, async () => {
                const json = { type: 'number', even: true } as JsonSchema<number>;
                const { even } = await importStandalone({
                    schemas: { even: json },
                    ajv: { keywords: [definition] },
                });
                const runtime = makeValidator(json, { keywords: [definition] });
                for (const value of [1, 2]) {
                    expect(even!.validate(value)).to.deep.equal(runtime.validate(value));
                }
            });
        }

        test('Ignores jsPropertySyntax', async () => {
            const { list } = await importStandalone({
                schemas: { list: arraySchema(numberSchema()) },
                // @ts-expect-error - not a JSON Pointer, so not supported
                ajv: { jsPropertySyntax: true },
            });
            expect(list!.validate(['5']).issues!.map(issue => issue.path)).to.deep.equal([[0]]);
        });
    });

    suite('Formats', () => {
        test('Standard formats and iri', async () => {
            const { formatted } = await importStandalone({
                schemas: {
                    formatted: objectSchema({
                        properties: {
                            at: stringSchema().format('date-time'),
                            id: stringSchema().format('uuid'),
                            iri: stringSchema().format('iri'),
                        },
                    }),
                },
            });
            expect(
                formatted!.is({
                    at: '2026-12-05T10:00:00Z',
                    id: '3f2c0a3e-6e8a-4a59-9c2b-1d2f3a4b5c6d',
                    iri: 'https://例え.テスト/パス',
                })
            ).to.equal(true);
            expect(formatted!.is({ at: 'yesterday' })).to.equal(false);
            expect(formatted!.is({ id: '123' })).to.equal(false);
            expect(formatted!.is({ iri: 'not an iri' })).to.equal(false);
        });

        test('idn formats from juniper-validator/idn', async () => {
            const { js } = standaloneModule({
                schemas: { host: stringSchema().format('idn-hostname') },
                ajv: { formats: idnFormats },
            });
            expect(js).to.contain('import * as juniperIdn from "juniper-validator/idn";');

            const { host, email } = await importStandalone({
                schemas: {
                    host: stringSchema().format('idn-hostname'),
                    email: stringSchema().format('idn-email'),
                },
                ajv: { formats: idnFormats },
            });
            expect(host!.is('例え.テスト')).to.equal(true);
            expect(host!.is('a..b')).to.equal(false);
            expect(email!.is('ユーザー@例え.テスト')).to.equal(true);
            expect(email!.is('nope')).to.equal(false);
        });

        test('Imports juniper-validator/idn only when its formats are passed', () => {
            const { js } = standaloneModule({ schemas: { user } });
            expect(js).not.to.contain('juniper-validator/idn');
        });

        test('Regular expressions and ignored formats', async () => {
            const { sku } = await importStandalone({
                schemas: {
                    sku: objectSchema({
                        properties: {
                            code: stringSchema().format('sku'),
                            text: stringSchema().format('text'),
                            word: stringSchema().format('word'),
                        },
                    }),
                },
                ajv: { formats: { sku: /^[A-Z]{3}-\d{4}$/v, text: true, word: '^\\w+$' } },
            });
            expect(sku!.is({ code: 'ABC-1234', text: 'anything', word: 'abc' })).to.equal(true);
            expect(sku!.is({ code: 'abc' })).to.equal(false);
            expect(sku!.is({ word: 'a b' })).to.equal(false);
        });

        test("The caller's format wins over a built-in one of the same name", async () => {
            const json = objectSchema({
                properties: {
                    day: stringSchema().format('date'),
                    link: stringSchema().format('iri'),
                },
            });
            const options = { formats: { date: /^x$/v, iri: true } } as const;
            const { custom } = await importStandalone({ schemas: { custom: json }, ajv: options });
            const runtime = makeValidator(json, options);
            for (const value of [{ day: 'x', link: 'not an iri' }, { day: '2024-01-01' }]) {
                expect(custom!.validate(value)).to.deep.equal(runtime.validate(value));
            }
            expect(custom!.is({ day: 'x', link: 'not an iri' })).to.equal(true);
            expect(custom!.is({ day: '2024-01-01' })).to.equal(false);
        });

        test('Rejects formats that are functions, naming them', () => {
            const isOdd = (value: string): boolean => value.length % 2 === 1;
            expect(() =>
                standaloneModule({
                    schemas: { user },
                    ajv: {
                        formats: {
                            even: (value: string) => value.length % 2 === 0,
                            odd: { validate: /^.$/v },
                            // A function named after an idn format is still not juniper-validator's
                            'idn-email': isOdd,
                            sku: /^\d+$/v,
                        },
                    },
                })
            ).to.throw(
                'standaloneModule can\'t write formats "even", "odd", "idn-email" into the module: only a regular expression (or a string, made one) and `true` can be, not a function or an object.'
            );
        });

        test('A regular expression that reads like a require of a helper is left as is', async () => {
            const { call } = await importStandalone({
                schemas: { call: stringSchema().format('call') },
                ajv: { formats: { call: /^require\("a"\).b$/v } },
            });
            expect(call!.is('require("a").b')).to.equal(true);
            expect(call!.is('nope')).to.equal(false);
        });

        test('Rejects an idn format under the other name', () => {
            expect(() =>
                standaloneModule({
                    schemas: { user },
                    ajv: { formats: { 'idn-email': idnFormats['idn-hostname'] } },
                })
            ).to.throw('standaloneModule can\'t write formats "idn-email" into the module');
        });
    });

    suite('Declarations', () => {
        test('Typed by the schemas of typesFrom', () => {
            expect(
                standaloneModule({ schemas: { b: user, a: tree }, typesFrom: '../src/schemas.js' })
                    .dts
            ).to.equal(
                [
                    "// Generated by juniper-validator's standaloneModule. Don't edit it: generate it again.",
                    'import type * as juniperStandalone from "juniper-validator/standalone";',
                    'import type * as juniperSchemas from "../src/schemas.js";',
                    '',
                    'declare const juniperExport0: juniperStandalone.JuniperValidator<juniperStandalone.StandaloneType<typeof juniperSchemas.a>>;',
                    'export { juniperExport0 as a };',
                    'declare const juniperExport1: juniperStandalone.JuniperValidator<juniperStandalone.StandaloneType<typeof juniperSchemas.b>>;',
                    'export { juniperExport1 as b };',
                    '',
                ].join('\n')
            );
        });

        test('unknown without typesFrom', () => {
            expect(standaloneModule({ schemas: { a: tree } }).dts).to.equal(
                [
                    "// Generated by juniper-validator's standaloneModule. Don't edit it: generate it again.",
                    'import type * as juniperStandalone from "juniper-validator/standalone";',
                    '',
                    'declare const juniperExport0: juniperStandalone.JuniperValidator<unknown>;',
                    'export { juniperExport0 as a };',
                    '',
                ].join('\n')
            );
        });

        test('StandaloneType of each kind of schema', () => {
            expectTypeOf<StandaloneType<typeof tree>>().toEqualTypeOf<Tree>();
            expectTypeOf<StandaloneType<JsonSchema<number>>>().toEqualTypeOf<number>();
            expectTypeOf<StandaloneType<{ type: 'string' }>>().toEqualTypeOf<unknown>();
            expectTypeOf<StandaloneType<never>>().toBeNever();
        });

        test('StandaloneType of any is never, so a wrong typesFrom fails to compile where it is used', () => {
            expectTypeOf<StandaloneType<any>>().toBeNever();
            // TypeScript's error type, which the declarations get under `skipLibCheck`, for a module that doesn't exist
            expectTypeOf<StandaloneType<typeof missingModule.user>>().toBeNever();
            // @ts-expect-error - Not exported, as when `typesFrom` doesn't export a key
            expectTypeOf<StandaloneType<typeof juniper.notExported>>().toBeNever();
        });
    });

    suite('juniper-validator/standalone', () => {
        test("Its types are its own, not Ajv's", () => {
            expectTypeOf(formats).toEqualTypeOf<Readonly<Record<string, unknown>>>();
            expectTypeOf<AjvValidate['errors']>().toEqualTypeOf<
                readonly AjvError[] | null | undefined
            >();
        });
    });

    suite('fromStandalone', () => {
        test('Narrows with an explicit type', () => {
            const isOne = Object.assign((data: unknown) => data === 1, { errors: null });
            const validator: JuniperValidator<1> = fromStandalone<1>(isOne, { const: 1 });
            const value: unknown = 1;
            validator.assert(value);
            expectTypeOf(value).toEqualTypeOf<1>();
        });
    });

    test('The standalone entry point loads neither Ajv compiler nor Juniper', async function (this: Context) {
        this.timeout(10_000);
        // V8 coverage lists every script a process compiles, ES module or CommonJS
        const coverage = await mkdtemp(path.join(tmpdir(), 'juniper-validator-graph-'));
        try {
            await promisify(execFile)(
                process.execPath,
                ['--input-type=module', '--eval', "import 'juniper-validator/standalone';"],
                {
                    cwd: path.join(import.meta.dirname, '..', '..'),
                    env: { NODE_V8_COVERAGE: coverage },
                }
            );
            const files = await readdir(coverage);
            const reports = await Promise.all(
                files.map(async file => readFile(path.join(coverage, file), 'utf8'))
            );
            const modules = reports.flatMap(report =>
                (JSON.parse(report) as { result: { url: string }[] }).result.map(({ url }) => url)
            );
            // Not vacuous: the graph is collected
            expect(modules).to.include(import.meta.resolve('juniper-validator/standalone'));
            expect(
                modules.some(module => module.endsWith('ajv/dist/runtime/ucs2length.js'))
            ).to.equal(true);
            expect(
                modules.filter(module =>
                    /\/node_modules\/juniper\/|ajv\/dist\/(?:2020|ajv|compile|core)\b/v.test(module)
                )
            ).to.deep.equal([]);
        } finally {
            await rm(coverage, { recursive: true });
        }
    });
});
