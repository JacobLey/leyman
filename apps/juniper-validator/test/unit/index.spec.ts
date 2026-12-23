import type { StandardJSONSchemaV1, StandardSchemaV1 } from '@standard-schema/spec';
import type { JsonSchema, SchemaType } from 'juniper';
import type { AssertionType, JuniperValidator, ValidatorType } from 'juniper-validator';
import { expectTypeOf } from 'expect-type';
import { expect } from '@leyman/expect';
import {
    arraySchema,
    customSchema,
    enumSchema,
    mergeSchema,
    nullSchema,
    numberSchema,
    objectSchema,
    stringSchema,
} from 'juniper';
import { makeValidator } from 'juniper-validator';
import { suite, test } from 'mocha-chain';
import { replacedValues } from '#test/helpers/replaced-values.js';

// Schema itself is an abstract class, so use NumberSchema
suite('juniper-validator', () => {
    const schema = mergeSchema().anyOf([
        numberSchema().exclusiveMinimum(2).maximum(13),
        stringSchema().contains('foo').endsWith('bar'),
    ]);

    const validator = makeValidator(schema);
    const valids = [5, 13, 'food bar', 'abc foo def bar'];
    const invalids = [2, 99, 'bar of food', true, null];

    suite('StandardSchema', () => {
        expectTypeOf(validator).toExtend<StandardSchemaV1<SchemaType<typeof schema>>>();

        test('Names juniper as its vendor', () => {
            expect(validator['~standard'].vendor).to.equal('juniper');
            expect(validator['~standard'].version).to.equal(1);
        });

        suite('validate', () => {
            test('validate', () => {
                expect(validator.validate).to.equal(validator['~standard'].validate);
            });

            test('success', () => {
                for (const valid of valids) {
                    expect(validator.validate(valid)).to.deep.equal({
                        value: valid,
                    });
                    expect(validator['~standard'].validate(valid)).to.deep.equal({
                        value: valid,
                    });
                }
            });

            test('failure', () => {
                for (const invalid of invalids) {
                    const result = validator.validate(invalid);
                    expect(result.issues).to.be.an.instanceOf(Array);
                    expect(result.issues!.length).to.be.greaterThan(0);
                }

                expect(validator.validate([]).issues!.map(issue => issue.message)).to.deep.equal([
                    'must be number',
                    'must be string',
                    'must match a schema in anyOf',
                ]);
            });

            test('Falls back to keyword when Ajv omits messages', () => {
                const quiet = makeValidator(numberSchema(), { messages: false });
                expect(quiet.validate('5').issues!.map(issue => issue.message)).to.deep.equal([
                    'must pass "type" keyword validation',
                ]);
            });
        });

        suite('path', () => {
            const objectValidator = makeValidator(
                objectSchema({
                    properties: {
                        list: arraySchema({
                            items: objectSchema({
                                properties: { 'a/~b': numberSchema() },
                            }),
                        }),
                        name: stringSchema(),
                    },
                    required: ['list', 'name'],
                }),
                { allErrors: true }
            );

            test('Root', () => {
                expect(validator.validate([]).issues!.map(issue => issue.path)).to.deep.equal([
                    [],
                    [],
                    [],
                ]);
            });

            test('Array indices and escaped keys', () => {
                expect(
                    objectValidator.validate({ list: [{}, { 'a/~b': 'x' }], name: 'Ada' }).issues
                ).to.deep.equal([
                    {
                        instancePath: '/list/1/a~1~0b',
                        schemaPath: '#/properties/list/items/properties/a~1~0b/type',
                        keyword: 'type',
                        params: { type: 'number' },
                        message: 'must be number',
                        path: ['list', 1, 'a/~b'],
                    },
                ]);
            });

            test('Missing properties', () => {
                expect(
                    objectValidator.validate({ list: [] }).issues!.map(issue => issue.path)
                ).to.deep.equal([['name']]);

                const dependent = makeValidator<object>({
                    type: 'object',
                    dependentRequired: { a: ['b'] },
                });
                expect(dependent.validate({ a: 1 }).issues!.map(issue => issue.path)).to.deep.equal(
                    [['b']]
                );
            });

            test('Extra properties', () => {
                const closed = makeValidator(
                    objectSchema({ properties: { a: numberSchema() } }).additionalProperties(false),
                    { allErrors: true }
                );
                expect(
                    closed.validate({ a: 1, b: 2, c: 3 }).issues!.map(issue => issue.path)
                ).to.deep.equal([['b'], ['c']]);

                const unevaluated = makeValidator(
                    objectSchema({ properties: { a: numberSchema() } })
                        .allOf(objectSchema({ properties: { b: numberSchema() } }))
                        .unevaluatedProperties(false)
                );
                expect(
                    unevaluated.validate({ a: 1, b: 2, c: 3 }).issues!.map(issue => issue.path)
                ).to.deep.equal([['c']]);
            });

            test('Ignores jsPropertySyntax', () => {
                const jsSyntax = makeValidator(
                    numberSchema(),
                    // @ts-expect-error - not a JSON Pointer, so not supported
                    { jsPropertySyntax: true }
                );
                const nested = makeValidator(
                    arraySchema({ items: numberSchema() }),
                    // @ts-expect-error - not a JSON Pointer, so not supported
                    { jsPropertySyntax: true }
                );
                expect(jsSyntax.validate('5').issues!.map(issue => issue.path)).to.deep.equal([[]]);
                expect(nested.validate(['5']).issues!.map(issue => issue.path)).to.deep.equal([
                    [0],
                ]);
            });
        });
    });

    suite('StandardJSONSchema', () => {
        expectTypeOf(validator).toExtend<StandardJSONSchemaV1<SchemaType<typeof schema>>>();

        test('Uses the Juniper schema', () => {
            expect(validator['~standard'].jsonSchema).to.equal(schema['~standard'].jsonSchema);
            expect(
                validator['~standard'].jsonSchema.input({ target: 'draft-2020-12' })
            ).to.deep.equal(schema.toJSON());
        });

        suite('JSON schema', () => {
            const json = { type: 'number' } as const;
            const jsonValidator = makeValidator<number>(json);

            test('draft-2020-12', () => {
                expect(
                    jsonValidator['~standard'].jsonSchema.input({ target: 'draft-2020-12' })
                ).to.equal(json);
                expect(
                    jsonValidator['~standard'].jsonSchema.output({ target: 'draft-2020-12' })
                ).to.equal(json);
            });

            test('Other targets are not supported', () => {
                expect(() =>
                    jsonValidator['~standard'].jsonSchema.input({ target: 'draft-07' })
                ).to.throw(Error, 'JSON Schema target: "draft-07" not supported');
            });
        });
    });

    suite('Metadata', () => {
        test('Juniper metadata is allowed in strict mode', () => {
            const withMetadata = makeValidator(
                objectSchema({
                    properties: {
                        list: arraySchema({ items: stringSchema().metadata('x-item', 1) }),
                        either: mergeSchema().anyOf([numberSchema().metadata('x-option', 2)]),
                    },
                    additionalProperties: false,
                }).metadata({ 'x-root': true })
            );
            expect(withMetadata.is({ list: ['a'], either: 1 })).to.equal(true);
            expect(withMetadata.is({ list: [1] })).to.equal(false);
            expect(withMetadata.is({ extra: 1 })).to.equal(false);
        });

        test('Juniper metadata is allowed in every subschema Ajv compiles', () => {
            const meta = { 'x-meta': true };
            const documents: Record<string, unknown>[] = [
                { type: 'object', additionalProperties: meta },
                { type: 'array', contains: meta },
                // Parsed, as an object literal with `then` would read as a thenable
                JSON.parse('{"if":{"x-meta":true},"then":{"type":"number"}}') as Record<
                    string,
                    unknown
                >,
                JSON.parse('{"if":true,"then":{"x-meta":true}}') as Record<string, unknown>,
                { if: true, else: meta },
                { type: 'array', items: meta },
                { not: meta },
                { type: 'object', propertyNames: meta },
                { type: 'array', unevaluatedItems: meta },
                { type: 'object', unevaluatedProperties: meta },
                { allOf: [meta] },
                { anyOf: [meta] },
                { oneOf: [meta] },
                { type: 'array', prefixItems: [meta] },
                { $defs: { a: meta }, $ref: '#/$defs/a' },
                { type: 'object', dependentSchemas: { a: meta } },
                { type: 'object', patternProperties: { '^a': meta } },
                { type: 'object', properties: { a: meta } },
            ];
            for (const document of documents) {
                expect(
                    () => makeValidator(customSchema(document)),
                    JSON.stringify(document)
                ).not.to.throw();
            }
        });

        test('Juniper metadata may have any name', () => {
            for (const name of [
                'my key',
                'x.owner',
                '1st',
                'größe',
                '',
                'constructor',
                'toString',
                'hasOwnProperty',
            ]) {
                const named = makeValidator(
                    stringSchema().metadata({ [name]: 1 } as Record<'x-any', number>)
                );
                expect(named.is('a'), name).to.equal(true);
                expect(named.is(1), name).to.equal(false);
            }
        });

        test('Unknown keywords in JSON schemas are still rejected', () => {
            expect(() => makeValidator({ type: 'number', 'x-raw': 1 })).to.throw(
                Error,
                'strict mode: unknown keyword: "x-raw"'
            );
        });

        test('Metadata in JSON schemas is registered with the keywords option', () => {
            const json = numberSchema().metadata('x-raw', 1).toJSON();
            const withKeywords = makeValidator(json, { keywords: ['x-raw'] });
            expect(withKeywords.is(1)).to.equal(true);
            expect(withKeywords.is('1')).to.equal(false);
        });
    });

    suite('JSON schema', () => {
        const jsonValidator = makeValidator<number>({
            type: 'number',
            exclusiveMinimum: 2,
            maximum: 13,
        });

        test('success', () => {
            expectTypeOf(jsonValidator).toEqualTypeOf<JuniperValidator<number>>();
            expect(jsonValidator.validate(5)).to.deep.equal({ value: 5 });
            expect(jsonValidator.is(13)).to.equal(true);
        });

        test('failure', () => {
            expect(jsonValidator.is(2)).to.equal(false);
            expect(jsonValidator.validate('5').issues!.map(issue => issue.message)).to.deep.equal([
                'must be number',
            ]);
        });
    });

    suite('is', () => {
        test('success', () => {
            for (const valid of valids) {
                expect(validator.is(valid)).to.equal(true);
            }
            expectTypeOf(validator.is).guards.toEqualTypeOf<SchemaType<typeof schema>>();
        });

        test('failure', () => {
            for (const invalid of invalids) {
                expect(validator.is(invalid)).to.equal(false);
            }
        });
    });

    suite('assert', () => {
        suite('success', () => {
            test('Using custom assertion statement', () => {
                const assert: (x: unknown) => asserts x is ValidatorType<typeof validator> =
                    validator.assert;
                for (const valid of valids) {
                    assert(valid);
                    expectTypeOf(valid).toEqualTypeOf<SchemaType<typeof schema>>();
                }
            });

            test('Using assertion type', () => {
                const assert: AssertionType<typeof validator> = validator.assert;
                for (const valid of valids) {
                    assert(valid);
                    expectTypeOf(valid).toEqualTypeOf<SchemaType<typeof schema>>();
                }
            });
        });

        test('failure', () => {
            const assert: AssertionType<typeof validator> = validator.assert;
            for (const invalid of invalids) {
                expect(() => {
                    assert(invalid);
                }).to.throw(Error, 'Value does not match schema');
            }

            expect(() => {
                assert([]);
            })
                .to.throw(Error)
                .that.nested.includes({
                    message: [
                        'Value does not match schema:',
                        '  (root): must be number',
                        '  (root): must be string',
                        '  (root): must match a schema in anyOf',
                    ].join('\n'),
                    'cause.length': 3,
                    'cause[0].message': 'must be number',
                    'cause[1].message': 'must be string',
                    'cause[2].message': 'must match a schema in anyOf',
                });
        });
    });

    test('assert escapes ~ and / in the path of an issue', () => {
        const escaped: JuniperValidator<unknown> = makeValidator(
            objectSchema({ properties: { 'a~b/c': numberSchema() } })
        );
        expect(() => {
            escaped.assert({ 'a~b/c': 'x' });
        }).to.throw(
            Error,
            ['Value does not match schema:', '  /a~0b~1c: must be number'].join('\n')
        );
    });

    test('assert names the path of each issue', () => {
        const users = objectSchema({
            properties: { id: numberSchema(), 'a/b': arraySchema({ items: numberSchema() }) },
            required: ['id'],
        });
        const assert: AssertionType<JuniperValidator<SchemaType<typeof users>>> =
            makeValidator(users).assert;
        expect(() => {
            assert({ 'a/b': [1, 'x'] });
        }).to.throw(
            Error,
            ['Value does not match schema:', "  /id: must have required property 'id'"].join('\n')
        );
        expect(() => {
            assert({ id: 1, 'a/b': [1, 'x'] });
        }).to.throw(
            Error,
            ['Value does not match schema:', '  /a~1b/1: must be number'].join('\n')
        );
    });

    suite('__proto__ keys Ajv mishandles', () => {
        const parse = (json: string): JsonSchema<unknown> =>
            JSON.parse(json) as JsonSchema<unknown>;
        const proto = (json: string): unknown => JSON.parse(json);

        test('Rejects one in a keyword whose keys Ajv skips, in any schema compiled along', () => {
            for (const keyword of ['dependencies', 'patternProperties', 'properties']) {
                expect(() =>
                    makeValidator(
                        parse(`{"allOf":[{"type":"object","${keyword}":{"__proto__":{}}}]}`)
                    )
                ).to.throw(
                    `Schema has a "__proto__" key in "${keyword}", which Ajv skips, so it would never be checked`
                );
            }
        });

        test('Rejects one in a schema a $ref reaches, wherever it is, inlined or not', () => {
            for (const isInlined of [true, false]) {
                const options = { keywords: ['x-lib'], useDefaults: true, inlineRefs: isInlined };
                expect(() =>
                    makeValidator(
                        parse(
                            '{"$ref":"#/x-lib/default","x-lib":{"default":{"type":"object","properties":{"__proto__":{}}}}}'
                        ),
                        options
                    )
                ).to.throw('Schema "#/x-lib/default" has a "__proto__" key in "properties"');
                expect(() =>
                    makeValidator(
                        parse(
                            '{"$ref":"#/$defs/a","$defs":{"a":{"type":"object","properties":{"x":{"$ref":"#/$defs/b"}}},"b":{"type":"object","properties":{"y":{"default":{"__proto__":1}}}}}}'
                        ),
                        options
                    )
                ).to.throw('Schema "#/$defs/b" has a "__proto__" key in a "default"');
            }
        });

        test('Names the schema at the end of a chain of $refs, where it is', () => {
            for (const isInlined of [true, false]) {
                expect(() =>
                    makeValidator(
                        parse(
                            '{"$ref":"#/$defs/x","$defs":{"x":{"$ref":"#/$defs/a~1b~0c"},"a/b~c":{"type":"object","properties":{"__proto__":{}}}}}'
                        ),
                        { inlineRefs: isInlined }
                    )
                ).to.throw('Schema "#/$defs/a~1b~0c" has a "__proto__" key in "properties"');
            }
            expect(() =>
                makeValidator(
                    { $ref: 'https://example.com/e#/$defs/x' },
                    {
                        schemas: [
                            parse(
                                '{"$id":"https://example.com/e","$defs":{"x":{"$ref":"#/$defs/y"},"y":{"type":"object","properties":{"__proto__":{}}}}}'
                            ),
                        ],
                    }
                )
            ).to.throw(
                'Schema "https://example.com/e#/$defs/y" has a "__proto__" key in "properties"'
            );
        });

        test("Rejects one in a schema of Ajv's schemas option that a $ref reaches", () => {
            expect(() =>
                makeValidator(
                    { $ref: 'https://example.com/a' },
                    {
                        schemas: {
                            a: parse(
                                '{"$id":"https://example.com/a","type":"object","properties":{"__proto__":{}}}'
                            ),
                        },
                    }
                )
            ).to.throw('Schema "https://example.com/a#" has a "__proto__" key in "properties"');
            expect(() =>
                makeValidator(
                    { $ref: 'https://example.com/c' },
                    {
                        schemas: [
                            { $id: 'https://example.com/c', $ref: 'https://example.com/d' },
                            parse(
                                '{"$id":"https://example.com/d","type":"object","properties":{"__proto__":{}}}'
                            ),
                        ],
                        inlineRefs: false,
                    }
                )
            ).to.throw('Schema "https://example.com/d#" has a "__proto__" key in "properties"');
        });

        test('Accepts one in a schema nothing compiles: data, an annotation or an unreferenced definition', () => {
            const annotated = makeValidator(
                parse(
                    '{"type":"object","x-example":{"properties":{"__proto__":1}},"$defs":{"unused":{"type":"object","properties":{"__proto__":{}}}}}'
                ),
                {
                    keywords: ['x-example'],
                    useDefaults: true,
                    schemas: [
                        parse(
                            '{"$id":"https://example.com/unused","type":"object","properties":{"__proto__":{}}}'
                        ),
                    ],
                }
            );
            expect(annotated.is({})).to.equal(true);
        });

        test('Checks a property named like a data keyword as the schema it is', () => {
            expect(() =>
                makeValidator(
                    parse(
                        '{"type":"object","properties":{"const":{"type":"object","properties":{"__proto__":{}}}}}'
                    )
                )
            ).to.throw('Schema has a "__proto__" key in "properties"');
        });

        test('Accepts one in dependentRequired and dependentSchemas, which Ajv checks', () => {
            const required = makeValidator(
                parse('{"type":"object","dependentRequired":{"__proto__":["a"]}}')
            );
            expect(required.is(proto('{"__proto__":1,"a":1}'))).to.equal(true);
            expect(required.is(proto('{"__proto__":1}'))).to.equal(false);
            const schemas = makeValidator(
                parse('{"type":"object","dependentSchemas":{"__proto__":{"required":["a"]}}}')
            );
            expect(schemas.is(proto('{"__proto__":1}'))).to.equal(false);
        });

        test('Rejects one under any applicator', () => {
            const reached = '{"type":"object","properties":{"__proto__":{}}}';
            for (const json of [
                `{"type":"object","additionalProperties":${reached}}`,
                `{"type":"array","contains":${reached}}`,
                `{"if":${reached},"then":true}`,
                `{"if":true,"then":${reached}}`,
                `{"if":true,"else":${reached}}`,
                `{"type":"array","items":${reached}}`,
                `{"not":${reached}}`,
                `{"type":"array","unevaluatedItems":${reached}}`,
                `{"type":"object","unevaluatedProperties":${reached}}`,
            ]) {
                expect(() => makeValidator(parse(json)), json).to.throw(
                    'Schema has a "__proto__" key in "properties"'
                );
            }
        });

        test('Names where a schema is in a document holding null', () => {
            expect(() =>
                makeValidator(
                    parse(
                        '{"$ref":"#/$defs/a","$defs":{"a":{"type":"object","properties":{"x":{"const":null},"y":{"$ref":"#/$defs/b"}}},"b":{"type":"object","properties":{"__proto__":{}}}}}'
                    ),
                    { inlineRefs: false }
                )
            ).to.throw('Schema "#/$defs/b" has a "__proto__" key in "properties"');
        });

        test("Rejects one that a $ref reaches from within another document's definition", () => {
            expect(() =>
                makeValidator(
                    { $ref: 'https://example.com/f#/$defs/x' },
                    {
                        schemas: [
                            parse(
                                '{"$id":"https://example.com/f","$defs":{"x":{"type":"object","properties":{"y":{"$ref":"#/$defs/y"}}},"y":{"type":"object","properties":{"__proto__":{}}}}}'
                            ),
                        ],
                    }
                )
            ).to.throw(
                'Schema "https://example.com/f#/$defs/y" has a "__proto__" key in "properties"'
            );
        });

        test('Accepts defaults holding null and objects without one', () => {
            const withDefaults = makeValidator(
                parse(
                    '{"type":"object","properties":{"x":{"default":{"a":null,"b":[{}]}},"y":{"default":null}}}'
                ),
                { useDefaults: true }
            );
            expect(withDefaults.validate({})).to.deep.equal({
                value: { x: { a: null, b: [{}] }, y: null },
            });
        });

        test('Rejects one in the default of any property', () => {
            expect(() =>
                makeValidator(
                    parse(
                        '{"type":"object","properties":{"x":{"default":1},"y":{"default":{"__proto__":1}}}}'
                    ),
                    { useDefaults: true }
                )
            ).to.throw('Schema has a "__proto__" key in a "default"');
        });

        test('Rejects one in a default that useDefaults inserts, and only with it', () => {
            for (const json of [
                '{"type":"object","properties":{"x":{"default":[{"__proto__":{"a":1}}]}}}',
                '{"allOf":[{"type":"object","properties":{"x":{"default":{"__proto__":1}}}}]}',
            ]) {
                expect(() => makeValidator(parse(json), { useDefaults: true })).to.throw(
                    'Schema has a "__proto__" key in a "default", which `useDefaults` would insert as the prototype of the value rather than a property (ajv-validator/ajv#2679)'
                );
                expect(() => makeValidator(parse(json), { useDefaults: 'empty' })).to.throw(
                    'Schema has a "__proto__" key in a "default"'
                );
                expect(() => makeValidator(parse(json))).not.to.throw();
            }
        });

        test('Accepts a property named default', () => {
            const named = makeValidator(
                parse('{"type":"object","properties":{"default":{"const":{"__proto__":1}}}}'),
                { useDefaults: true }
            );
            expect(named.is(proto('{"default":{"__proto__":1}}'))).to.equal(true);
            expect(named.is({ default: {} })).to.equal(false);
        });

        test('Accepts one in a const or an enum, whatever keys sit beside it', () => {
            const point = makeValidator(parse('{"const":{"properties":{"__proto__":1}}}'));
            expect(point.is(proto('{"properties":{"__proto__":1}}'))).to.equal(true);
            expect(point.is({ properties: {} })).to.equal(false);
            const listed = makeValidator(parse('{"enum":[{"dependencies":{"__proto__":1}}]}'));
            expect(listed.is(proto('{"dependencies":{"__proto__":1}}'))).to.equal(true);
            expect(listed.is({ dependencies: {} })).to.equal(false);
        });
    });

    for (const { title, schema: document, options, json, paths } of replacedValues) {
        test(`Issue paths go on below a value ${title}`, () => {
            const { issues } = makeValidator(document, options).validate(JSON.parse(json));
            expect(issues!.map(issue => issue.path)).to.deep.equal(paths);
        });
    }

    suite('An $id holding */', () => {
        const $id = 'https://example.com/*/;globalThis.pwned=1;/*';

        test('Is rejected where Ajv would write it into a comment of the code it runs', () => {
            for (const code of [{ source: true }, { process: (source: string) => source }]) {
                expect(() => makeValidator({ $id, type: 'string' }, { code })).to.throw(
                    `Schema has an $id holding "*/", which makeValidator can't compile with Ajv's \`code.source\` or \`code.process\` option (${JSON.stringify($id)}): Ajv writes each $id into a comment of its code, which "*/" would end`
                );
            }
        });

        test('Is rejected in a subschema, and in the schemas option', () => {
            const code = { source: true };
            expect(() =>
                makeValidator(
                    { $ref: '#/$defs/a', $defs: { a: { $id, type: 'string' } } },
                    { code }
                )
            ).to.throw('Schema has an $id holding "*/"');
            expect(() =>
                makeValidator({ $ref: $id }, { code, schemas: { a: { $id, type: 'string' } } })
            ).to.throw('Schema "a" of Ajv\'s `schemas` option has an $id holding "*/"');
        });

        test('Is accepted otherwise', () => {
            expect(makeValidator({ $id, type: 'string' }).is('a')).to.equal(true);
        });

        test('Leaves others alone with those options', () => {
            const $ref = 'https://example.com/a';
            const withSource = makeValidator(
                { $ref },
                { code: { source: true }, schemas: { a: { $id: $ref, type: 'string' } } }
            );
            expect(withSource.is('a')).to.equal(true);
        });
    });

    suite('$async schemas', () => {
        const message =
            "juniper-validator doesn't support `$async` schemas: Ajv validates one asynchronously, returning a Promise, but a JuniperValidator's `is`, `assert` and `validate` return their result as they're called";

        test('Rejects an $async root', () => {
            expect(() => makeValidator({ $async: true, type: 'number' })).to.throw(Error, message);
            expect(() =>
                makeValidator({
                    $async: true,
                    $ref: '#/$defs/count',
                    $defs: { count: { $async: true, type: 'number' } },
                })
            ).to.throw(Error, message);
        });

        test('Accepts $async: false', () => {
            const sync = makeValidator({ $async: false, type: 'number' });
            expect(sync.is(5)).to.equal(true);
            expect(sync.is('5')).to.equal(false);
        });

        test('Ajv rejects an $async subschema under a root that is not', () => {
            const count = { $async: true, type: 'number' } as const;
            expect(() => makeValidator({ anyOf: [count] })).to.throw('async schema in sync schema');
            expect(() => makeValidator({ $ref: '#/$defs/count', $defs: { count } })).to.throw(
                'async schema in sync schema'
            );
            expect(() =>
                makeValidator({ $ref: 'count' }, { schemas: { count: { $id: 'count', ...count } } })
            ).to.throw('async schema in sync schema');
            expect(() =>
                makeValidator(
                    { type: 'number', even: true },
                    {
                        keywords: [
                            {
                                keyword: 'even',
                                async: true,
                                validate: async (_schema: unknown, data: number) => data % 2 === 0,
                            },
                        ],
                    }
                )
            ).to.throw('async keyword in sync schema');
        });
    });

    suite('Coercion', () => {
        const coerceMessage =
            "Value only matches schema once coerced (Ajv's `coerceTypes` option), which replaces the value itself: use `validate()`, which returns the coerced value";

        test('validate returns the coerced root value', () => {
            const count = makeValidator(numberSchema(), { coerceTypes: true });
            expect(count.validate('10')).to.deep.equal({ value: 10 });
            expect(count.validate(10)).to.deep.equal({ value: 10 });
            expect(count.validate('ten')).to.have.property('issues').with.length(1);
        });

        test('validate returns a root wrapped in an array', () => {
            const tags = makeValidator(arraySchema(stringSchema()), { coerceTypes: 'array' });
            expect(tags.validate('a')).to.deep.equal({ value: ['a'] });
        });

        test('Issue paths follow the coerced value', () => {
            const numbers: JuniperValidator<number[]> = makeValidator(arraySchema(numberSchema()), {
                coerceTypes: 'array',
            });
            expect(numbers.validate('x'))
                .to.have.nested.property('issues[0].path')
                .that.deep.equals([0]);
            expect(() => {
                numbers.assert('x');
            }).to.throw(Error, '  /0: must be number');
        });

        test('is and assert reject a root that only matches once coerced', () => {
            const count: JuniperValidator<number> = makeValidator(numberSchema(), {
                coerceTypes: true,
            });
            expect(count.is('10')).to.equal(false);
            expect(() => {
                count.assert('10');
            }).to.throw(Error, coerceMessage);
            expect(count.is(10)).to.equal(true);
            count.assert(10);
        });

        test('Nested values are coerced in place, so is and assert accept them', () => {
            const query: JuniperValidator<{ limit: number }> = makeValidator(
                objectSchema({ properties: { limit: numberSchema() }, required: ['limit'] }),
                { coerceTypes: true }
            );
            const value = { limit: '5' };
            expect(query.is(value)).to.equal(true);
            expect(value).to.deep.equal({ limit: 5 });
            const other = { limit: '6' };
            query.assert(other);
            expect(other).to.deep.equal({ limit: 6 });
            const third = { limit: '7' };
            expect(query.validate(third)).to.have.property('value').that.equals(third);
            expect(third).to.deep.equal({ limit: 7 });
        });

        test('An unchanged NaN is not taken for a coerced one', () => {
            const nan = makeValidator(numberSchema(), { coerceTypes: true, strictNumbers: false });
            expect(nan.is(Number.NaN)).to.equal(true);
        });
    });

    test('Validates standard formats', () => {
        const email = makeValidator(stringSchema({ format: 'email' }));
        expect(email.is('ann@example.com')).to.equal(true);
        expect(email.is('not an email')).to.equal(false);

        const uuid = makeValidator(stringSchema({ format: 'uuid' }));
        expect(uuid.is('3f2c0a3e-6e8a-4a59-9c2b-1d2f3a4b5c6d')).to.equal(true);
        expect(uuid.is('123')).to.equal(false);
    });

    suite("The caller's formats", () => {
        test('Win over a built-in one of the same name', () => {
            const date = makeValidator(stringSchema().format('date'), {
                formats: { date: /^x$/v },
            });
            expect(date.is('x')).to.equal(true);
            expect(date.is('2024-01-01')).to.equal(false);

            const iri = makeValidator(stringSchema().format('iri'), { formats: { iri: true } });
            expect(iri.is('not an iri')).to.equal(true);
        });

        test('Are skipped when empty, as Ajv skips them', () => {
            const date = makeValidator(stringSchema().format('date'), { formats: { date: '' } });
            expect(date.is('2024-01-01')).to.equal(true);
            expect(date.is('x')).to.equal(false);
        });
    });

    test('Leaves the idn- formats to juniper-validator/idn', () => {
        for (const format of ['idn-hostname', 'idn-email']) {
            expect(() => makeValidator(stringSchema().format(format))).to.throw(
                Error,
                [
                    `unknown format "${format}" ignored in schema at path "#"`,
                    "Pass the `idn-hostname` and `idn-email` formats from `juniper-validator/idn`: `import { idnFormats } from 'juniper-validator/idn'`, then `makeValidator(schema, { formats: idnFormats })`.",
                ].join('\n')
            );
        }
        // Formats Ajv doesn't know are still rejected, without the hint
        expect(() => makeValidator({ type: 'string', format: 'idn-other' })).to.throw(
            /^unknown format "idn-other" ignored in schema at path "#"$/v
        );
    });

    test('Validates open tuples', () => {
        const tuple = makeValidator(arraySchema().prefixItem(stringSchema()));
        expect(tuple.is(['a'])).to.equal(true);
        expect(tuple.is(['a', 1])).to.equal(true);
        expect(tuple.is([1])).to.equal(false);

        // Still opt in to Ajv's check
        expect(() =>
            makeValidator(arraySchema().prefixItem(stringSchema()), { strictTuples: true })
        ).to.throw('strict mode: "prefixItems" is 1-tuple');
    });

    suite('Strict mode', () => {
        test('A property in both properties and patternProperties must match both', () => {
            const matching = makeValidator(
                objectSchema()
                    .properties({ abc: stringSchema() })
                    .patternProperties('^a', stringSchema().maxLength(2))
            );
            expect(matching.is({ abc: 'xy' })).to.equal(true);
            expect(matching.is({ abc: 'xyz' })).to.equal(false);

            // Still opt in to Ajv's check
            expect(() =>
                makeValidator(
                    objectSchema()
                        .properties({ abc: stringSchema() })
                        .patternProperties('^a', stringSchema()),
                    { allowMatchingProperties: false }
                )
            ).to.throw('strict mode: property abc matches pattern ^a');
        });

        test('A required property may be described by patternProperties', () => {
            const required = makeValidator({
                type: 'object',
                patternProperties: { '^x-': { type: 'string' } },
                required: ['x-id'],
            });
            expect(required.is({ 'x-id': 'a' })).to.equal(true);
            expect(required.is({})).to.equal(false);
        });

        suite('A part of the schema that never applies is rejected with what to change', () => {
            test('A branch of a type the parent never accepts', () => {
                expect(() =>
                    makeValidator(
                        objectSchema().anyOf([
                            objectSchema({ properties: { a: stringSchema() } }),
                            nullSchema(),
                        ])
                    )
                )
                    .to.throw(
                        [
                            'strict mode: type "null" not allowed by context "object" at "#/anyOf/1" (strictTypes)',
                            'This subschema only accepts a type that its parent never does',
                        ].join('\n')
                    )
                    .with.nested.property(
                        'cause.message',
                        'strict mode: type "null" not allowed by context "object" at "#/anyOf/1" (strictTypes)'
                    );
            });

            test('A keyword for a type the schema never accepts', () => {
                expect(() =>
                    makeValidator(
                        objectSchema().allOf(
                            customSchema<Record<string, unknown>>({ minLength: 1 })
                        )
                    )
                ).to.throw('Remove it, or accept that type.');
            });

            test('Contradictory contains limits', () => {
                expect(() =>
                    makeValidator(
                        arraySchema().contains(stringSchema()).minContains(2).maxContains(1)
                    )
                ).to.throw('Lower `minContains` or raise `maxContains`.');
                expect(() =>
                    makeValidator(arraySchema().contains(stringSchema()).minContains(0))
                ).to.throw('Remove both, or set `maxContains`.');
            });

            test('Other errors are unchanged', () => {
                expect(() => makeValidator({ type: 'object', unknownKeyword: 1 })).to.throw(
                    /^strict mode: unknown keyword: "unknownKeyword"$/v
                );
            });

            test('A thrown value that is not an Error is unchanged', () => {
                const thrown = Symbol('thrown');
                expect(() =>
                    makeValidator(
                        { type: 'object', thrower: true },
                        {
                            keywords: [
                                {
                                    keyword: 'thrower',
                                    compile: () => {
                                        throw thrown;
                                    },
                                },
                            ],
                        }
                    )
                )
                    .to.throw()
                    .that.equals(thrown);
            });
        });
    });

    test('Validates discriminated oneOf', () => {
        const pet = makeValidator(
            objectSchema().oneOf(
                [
                    objectSchema({
                        properties: { kind: enumSchema({ enum: ['a'] as const }) },
                        required: ['kind'],
                    }),
                    objectSchema({
                        properties: {
                            kind: enumSchema({ enum: ['b'] as const }),
                            b: numberSchema(),
                        },
                        required: ['kind', 'b'],
                    }),
                ],
                { discriminator: 'kind' }
            )
        );

        expect(pet.is({ kind: 'a' })).to.equal(true);
        expect(pet.is({ kind: 'b', b: 1 })).to.equal(true);
        expect(pet.is({ kind: 'b' })).to.equal(false);
        expect(pet.is({ kind: 'c' })).to.equal(false);
        // Ajv's discriminator picks the branch by its tag, so an unknown tag is the one issue
        const { issues } = pet.validate({ kind: 'c' });
        expect(issues).to.have.length(1);
        expect(issues).to.have.nested.property('[0].keyword', 'discriminator');
    });
});
