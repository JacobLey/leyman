import type { StandardJSONSchemaV1 } from '@standard-schema/spec';
import type { SchemaType, StandardSchemaOptions } from 'juniper';
import type { StandardDocuments } from '#test/data/imported.js';
import type { AvailableProperties } from '#test/types.js';
import { expectTypeOf } from 'expect-type';
import { Type } from 'typebox';
import { z } from 'zod';
import { expect } from '@leyman/expect';
import {
    arraySchema,
    components,
    defineRecursive,
    ImportedSchema,
    importedSchema,
    objectSchema,
    standardSchema,
    stringSchema,
} from 'juniper';
import { before, suite, test } from 'mocha-chain';
import { compile } from '#test/ajv.js';
import { handWritten, typebox, zod } from '#test/data/imported.js';

/**
 * A Standard JSON Schema source that serves captured documents.
 *
 * @param documents - document per target
 * @returns source that serves them, whichever side is asked for
 */
const sourceOf = (documents: Partial<StandardDocuments>): StandardJSONSchemaV1 => {
    const serve = ({ target }: StandardJSONSchemaV1.Options): Record<string, unknown> =>
        documents[target as keyof StandardDocuments]!;
    return {
        '~standard': { version: 1, vendor: 'fixture', jsonSchema: { input: serve, output: serve } },
    };
};

const draft07 = (schema: StandardJSONSchemaV1): Record<string, unknown> =>
    schema['~standard'].jsonSchema.input({ target: 'draft-07' });

interface Category {
    name: string;
    children: Category[];
}
const zodCategory: z.ZodType<Category> = z.object({
    name: z.string(),
    get children() {
        return z.array(zodCategory);
    },
});
const zodUser = z.object({ id: z.string() }).meta({ id: 'User' });
const zodEmail = z.string().min(3);

/**
 * The Zod schemas the fixtures were captured from, and the options they were captured with.
 */
const zodSources: Record<keyof typeof zod, [z.ZodType, Record<string, unknown>?]> = {
    recursiveRoot: [zodCategory],
    recursive: [z.object({ top: zodCategory, other: zodCategory })],
    reused: [z.object({ a: zodEmail, b: zodEmail }), { reused: 'ref' }],
    metaRoot: [zodUser],
    metaInner: [z.object({ owner: zodUser, members: z.array(zodUser) })],
    oddNames: [
        z.object({
            a: z.string().meta({ id: 'My Type' }),
            b: z.number().meta({ id: '50%' }),
            c: z.boolean().meta({ id: 'ü.x' }),
            d: z.string().max(5).meta({ id: 'a/b~c' }),
        }),
    ],
};

const typeboxNode = Type.Cyclic(
    { Node: Type.Object({ value: Type.Number(), next: Type.Optional(Type.Ref('Node')) }) },
    'Node'
);
const typeboxLabelNode = Type.Cyclic(
    { Node: Type.Object({ label: Type.String(), children: Type.Array(Type.Ref('Node')) }) },
    'Node'
);
const typeboxSources: Record<keyof typeof typebox, unknown> = {
    cyclic: typeboxNode,
    otherCyclic: typeboxLabelNode,
    twoNodes: Type.Object({ a: typeboxNode, b: typeboxLabelNode }),
    dangling: Type.Object({ a: Type.Ref('Missing') }),
};

/**
 * The definitions each Zod fixture is hoisted into under the name `Zod`, given the `$ref` prefix of the target.
 */
const zodDefinitions: Record<keyof typeof zod, (path: string) => Record<string, unknown>> = {
    recursiveRoot: path => ({
        Zod: {
            type: 'object',
            properties: {
                name: { type: 'string' },
                children: { type: 'array', items: { $ref: `${path}Zod` } },
            },
            required: ['name', 'children'],
        },
    }),
    recursive: path => ({
        Zod: {
            type: 'object',
            properties: {
                top: { $ref: `${path}Zod.__schema0` },
                other: { $ref: `${path}Zod.__schema0` },
            },
            required: ['top', 'other'],
        },
        'Zod.__schema0': {
            type: 'object',
            properties: {
                name: { type: 'string' },
                children: { type: 'array', items: { $ref: `${path}Zod.__schema0` } },
            },
            required: ['name', 'children'],
        },
    }),
    reused: path => ({
        Zod: {
            type: 'object',
            properties: {
                a: { $ref: `${path}Zod.__schema0` },
                b: { $ref: `${path}Zod.__schema0` },
            },
            required: ['a', 'b'],
        },
        'Zod.__schema0': { type: 'string', minLength: 3 },
    }),
    metaRoot: path => ({
        Zod: { $ref: `${path}Zod.User` },
        'Zod.User': { type: 'object', properties: { id: { type: 'string' } }, required: ['id'] },
    }),
    metaInner: path => ({
        Zod: {
            type: 'object',
            properties: {
                owner: { $ref: `${path}Zod.User` },
                members: { type: 'array', items: { $ref: `${path}Zod.User` } },
            },
            required: ['owner', 'members'],
        },
        'Zod.User': { type: 'object', properties: { id: { type: 'string' } }, required: ['id'] },
    }),
    oddNames: path => ({
        Zod: {
            type: 'object',
            properties: {
                a: { $ref: `${path}Zod.My%20Type` },
                b: { $ref: `${path}Zod.50%25` },
                c: { $ref: `${path}Zod.%C3%BC.x` },
                d: { $ref: `${path}Zod.a~1b~0c` },
            },
            required: ['a', 'b', 'c', 'd'],
        },
        'Zod.50%': { type: 'number' },
        'Zod.My Type': { type: 'string' },
        'Zod.a/b~c': { type: 'string', maxLength: 5 },
        'Zod.ü.x': { type: 'boolean' },
    }),
};

const { oddNames: oddNameDefinitions, ...openApiDefinitions } = zodDefinitions;

/**
 * The definitions each plain document is hoisted into under the name `Doc`, given the `$ref` prefix.
 */
const documentDefinitions = {
    cyclic: (path: string) => ({
        Doc: { $ref: `${path}Doc.Node` },
        'Doc.Node': {
            type: 'object',
            required: ['value'],
            properties: { value: { type: 'number' }, next: { $ref: `${path}Doc.Node` } },
        },
    }),
    idResource: (path: string) => ({
        Doc: {
            type: 'object',
            properties: {
                billing: { $ref: `${path}Doc.address` },
                shipping: { $ref: `${path}Doc.address` },
                zip: { $ref: `${path}Doc.$defs.address.$defs.zip` },
                previous: { $ref: `${path}Doc` },
            },
        },
        'Doc.$defs.address.$defs.zip': { type: 'string', pattern: String.raw`^\d{5}$` },
        'Doc.address': {
            type: 'object',
            properties: { zip: { $ref: `${path}Doc.$defs.address.$defs.zip` } },
        },
    }),
    anchor: (path: string) => ({
        Doc: {
            type: 'object',
            properties: {
                a: { $ref: `${path}Doc.item` },
                b: { $ref: `${path}Doc.always` },
                c: { $ref: `${path}Doc.never` },
                d: { not: { $ref: `${path}Doc.item` } },
            },
            additionalProperties: false,
        },
        'Doc.always': {},
        'Doc.item': { type: 'number' },
        'Doc.never': { not: {} },
    }),
} satisfies Partial<
    Record<keyof typeof handWritten | keyof typeof typebox, (path: string) => unknown>
>;
const documents = { ...typebox, ...handWritten };

suite('ImportedSchema', () => {
    suite('Fixtures', () => {
        for (const [name, [schema, libraryOptions]] of Object.entries(zodSources)) {
            test(`Zod still emits ${name}`, () => {
                const { jsonSchema } = schema['~standard'];

                expect({
                    'draft-2020-12': jsonSchema.input({ target: 'draft-2020-12', libraryOptions }),
                    'openapi-3.0': jsonSchema.input({ target: 'openapi-3.0', libraryOptions }),
                }).to.deep.equal(zod[name as keyof typeof zod]);
            });
        }

        for (const [name, schema] of Object.entries(typeboxSources)) {
            test(`TypeBox still emits ${name}`, () => {
                expect(structuredClone(schema)).to.deep.equal(
                    typebox[name as keyof typeof typebox]
                );
            });
        }
    });

    suite('standardSchema', () => {
        for (const [name, definitions] of Object.entries(zodDefinitions)) {
            // Built in each test rather than when the suite loads, where a failure would stop every suite
            const load = (): ImportedSchema<unknown> =>
                standardSchema(sourceOf(zod[name as keyof typeof zod]), 'Zod');

            test(`Zod ${name} as draft 2020-12`, () => {
                expect(load().toJSON()).to.deep.equal({
                    $ref: '#/$defs/Zod',
                    $defs: definitions('#/$defs/'),
                });
            });

            test(`Zod ${name} as draft-07`, () => {
                expect(draft07(load())).to.deep.equal({
                    $ref: '#/definitions/Zod',
                    definitions: definitions('#/definitions/'),
                });
            });
        }

        for (const [name, definitions] of Object.entries(openApiDefinitions)) {
            test(`Zod ${name} as OpenAPI 3.0`, () => {
                const schema = standardSchema(sourceOf(zod[name as keyof typeof zod]), 'Zod');

                expect(schema.toJSON({ openApi30: true })).to.deep.equal({
                    $ref: '#/components/schemas/Zod',
                });
                expect(components([schema], { openApi30: true })).to.deep.equal(
                    definitions('#/components/schemas/')
                );
            });
        }

        test('Rejects a definition name OpenAPI 3.0 does not allow', () => {
            const schema = standardSchema(sourceOf(zod.oddNames), 'Zod');

            expect(() => schema.toJSON({ openApi30: true })).to.throw(
                'Imported schema "Zod": The name "Zod.My Type" for the schema at "#/definitions/My Type" is not allowed by OpenAPI 3.0, which takes letters, digits, ".", "-" and "_"'
            );
            expect(oddNameDefinitions('')).to.have.property('Zod.My Type');
        });

        test('Rejects a "$schema" in an OpenAPI 3.0 document', () => {
            const schema = standardSchema(
                sourceOf({
                    'draft-2020-12': zod.recursiveRoot['draft-2020-12'],
                    'openapi-3.0': zod.recursiveRoot['draft-2020-12'],
                }),
                'Zod'
            );

            expect(() => schema.toJSON({ openApi30: true })).to.throw(
                'Imported schema "Zod": "$schema": "https://json-schema.org/draft/2020-12/schema" at "#" is not the "openapi-3.0" dialect'
            );
        });

        test('Validates odd definition names with Ajv', () => {
            const validate = compile(standardSchema(sourceOf(zod.oddNames), 'Zod').toJSON());

            expect(validate({ a: 'a', b: 1, c: true, d: 'short' })).to.equal(true);
            expect(validate({ a: 'a', b: 1, c: true, d: 'too long' })).to.equal(false);
        });

        test('Infers the input type of the source', () => {
            const source = z.object({ id: z.string(), count: z.number().default(1) });
            const schema = standardSchema(source, 'Counter');

            expectTypeOf<SchemaType<typeof schema>>().toEqualTypeOf<{
                id: string;
                count?: number | undefined;
            }>();
            expect(schema.toJSON()).to.deep.equal({
                $ref: '#/$defs/Counter',
                $defs: {
                    Counter: {
                        type: 'object',
                        properties: {
                            id: { type: 'string' },
                            count: { default: 1, type: 'number' },
                        },
                        required: ['id'],
                    },
                },
            });
        });

        test('Imports the output of the source', () => {
            const source = z.object({ id: z.string(), count: z.number().default(1) });
            const schema = standardSchema(source, 'Counter', { io: 'output' });

            expectTypeOf<SchemaType<typeof schema>>().toEqualTypeOf<{
                id: string;
                count: number;
            }>();
            expect(components([schema])).to.deep.equal({
                Counter: {
                    type: 'object',
                    properties: {
                        id: { type: 'string' },
                        count: { default: 1, type: 'number' },
                    },
                    required: ['id', 'count'],
                    additionalProperties: false,
                },
            });
        });

        test('Passes library options to the source', () => {
            const schema = standardSchema(z.object({ a: zodEmail, b: zodEmail }), 'Zod', {
                libraryOptions: { reused: 'ref' },
            });

            expect(schema.toJSON()).to.deep.equal({
                $ref: '#/$defs/Zod',
                $defs: zodDefinitions.reused('#/$defs/'),
            });
        });

        test('Asks the source once per target', () => {
            const asked: string[] = [];
            const serve = ({ target }: StandardJSONSchemaV1.Options): Record<string, unknown> => {
                asked.push(target);
                return { type: 'string' };
            };
            const schema = standardSchema(
                {
                    '~standard': {
                        version: 1,
                        vendor: 'fixture',
                        jsonSchema: { input: serve, output: serve },
                    },
                },
                'Text'
            );

            expect(asked).to.deep.equal(['draft-2020-12']);
            schema.toJSON();
            schema.toJSON({ definitionsPath: '#/elsewhere/' });
            draft07(schema);
            expect(asked).to.deep.equal(['draft-2020-12']);
            schema.toJSON({ openApi30: true });
            components([schema], { openApi30: true });
            expect(asked).to.deep.equal(['draft-2020-12', 'openapi-3.0']);
        });

        test('ImportedSchema.create copies each document as soon as it is returned', () => {
            const served = {
                'draft-2020-12': { type: 'object', required: ['a'] },
                'openapi-3.0': { type: 'object', required: ['a'] },
            };
            const schema = ImportedSchema.create({
                name: 'Doc',
                document: target => served[target],
            });

            served['draft-2020-12'].required.push('b');
            expect(components([schema])).to.deep.equal({
                Doc: { type: 'object', required: ['a'] },
            });
            expect(components([schema], { openApi30: true })).to.deep.equal({
                Doc: { type: 'object', required: ['a'] },
            });
            served['openapi-3.0'].required.push('b');
            expect(
                components([schema], {
                    openApi30: true,
                    definitionsPath: '#/components/x-schemas/',
                })
            ).to.deep.equal({ Doc: { type: 'object', required: ['a'] } });
        });

        test('Throws when called if the source has no draft 2020-12 document', () => {
            expect(() => standardSchema(z.object({ at: z.date() }), 'Event')).to.throw(
                'Date cannot be represented in JSON Schema'
            );
        });

        test('Throws when called if the document can not be imported', () => {
            expect(() =>
                standardSchema(sourceOf({ 'draft-2020-12': { $ref: '#/$defs/a' } }), 'Zod')
            )
                .to.throw(Error)
                .with.property(
                    'message',
                    'Imported schema "Zod": "$ref": "#/$defs/a" at "#" does not resolve to a schema in the document'
                );
        });

        test('Is not changed by a change to the source after the call', () => {
            const document = { type: 'object', required: ['a'] };
            const schema = standardSchema(sourceOf({ 'draft-2020-12': document }), 'Doc');

            document.required.push('b');

            expect(schema.toJSON().$defs).to.deep.equal({
                Doc: { type: 'object', required: ['a'] },
            });
        });

        test('Rejects an ambiguous Zod id', () => {
            const source = z.object({
                a: z.string().meta({ id: 'a%20b' }),
                b: z.number().meta({ id: 'a b' }),
            });

            expect(() => standardSchema(source, 'Zod'))
                .to.throw(Error)
                .with.property(
                    'message',
                    'Imported schema "Zod": "$ref": "#/$defs/a%20b" at "#/properties/a" is ambiguous: as written it refers to "#/$defs/a%20b", percent-decoded to "#/$defs/a b"'
                );
        });

        test('Imports a Zod id that reads as percent-encoded', () => {
            const validate = compile(
                standardSchema(z.object({ a: z.string().meta({ id: 'a%20c' }) }), 'Zod').toJSON()
            );

            expect(validate({ a: 'text' })).to.equal(true);
            expect(validate({ a: 1 })).to.equal(false);
        });

        test('Types a side that may be either as either', () => {
            const source = z.object({ count: z.number().default(1) });
            const io = 'output' as 'input' | 'output';
            const options: StandardSchemaOptions = {};
            const schema = standardSchema(source, 'Counter', { io });

            expectTypeOf<SchemaType<typeof schema>>().toEqualTypeOf<
                { count: number } | { count?: number | undefined }
            >();
            expectTypeOf<
                SchemaType<ReturnType<typeof standardSchema<typeof source>>>
            >().toEqualTypeOf<{ count?: number | undefined }>();
            expectTypeOf(standardSchema(source, 'Counter', options)).toEqualTypeOf<
                ImportedSchema<{ count: number } | { count?: number | undefined }>
            >();
            expect(components([schema]).Counter)
                .to.have.property('required')
                .that.deep.equals(['count']);
        });

        test('Throws when a method that is not available is called anyway', () => {
            const schema = standardSchema(sourceOf(zod.reused), 'Zod') as unknown as {
                nullable: () => unknown;
                description: (description: string) => unknown;
            };

            expect(() => schema.nullable()).to.throw(
                "Imported schema \"Zod\" can't be changed: only toJSON(), cast() and ['~standard'] apply to it"
            );
            expect(() => schema.description('text')).to.throw(
                'Imported schema "Zod" can\'t be changed'
            );
        });

        test('Only serializing and casting are available', () => {
            // eslint-disable-next-line @typescript-eslint/no-unused-vars -- Only its type is asserted
            const schema = standardSchema(sourceOf(zod.reused), 'Zod');

            expectTypeOf<AvailableProperties<typeof schema>>().toEqualTypeOf<
                'cast' | 'toJSON' | '~standard'
            >();
        });
    });

    suite('importedSchema', () => {
        for (const [name, definitions] of Object.entries(documentDefinitions)) {
            const load = (): ImportedSchema<unknown> =>
                importedSchema(documents[name as keyof typeof documentDefinitions], 'Doc');

            test(`${name} as draft 2020-12`, () => {
                expect(load().toJSON()).to.deep.equal({
                    $ref: '#/$defs/Doc',
                    $defs: definitions('#/$defs/'),
                });
            });

            test(`${name} as draft-07`, () => {
                expect(draft07(load())).to.deep.equal({
                    $ref: '#/definitions/Doc',
                    definitions: definitions('#/definitions/'),
                });
            });

            test(`${name} compiles with Ajv`, () => {
                expect(compile(load().toJSON())).to.be.a('function');
            });
        }

        test('Hoists schemas referenced outside "$defs", one inside another', () => {
            expect(importedSchema(handWritten.pointer, 'Doc').toJSON()).to.deep.equal({
                $ref: '#/$defs/Doc',
                $defs: {
                    Doc: {
                        type: 'object',
                        properties: {
                            a: { $ref: '#/$defs/Doc.properties.a' },
                            b: { $ref: '#/$defs/Doc.properties.a' },
                            c: { $ref: '#/$defs/Doc.properties.c' },
                            e: { $ref: '#/$defs/Doc.properties.c.properties.d' },
                            f: { $ref: '#/$defs/Doc.properties.c' },
                            g: {
                                type: 'array',
                                prefixItems: [{ $ref: '#/$defs/Doc.properties.g.prefixItems.0' }],
                                items: { $ref: '#/$defs/Doc.properties.g.prefixItems.0' },
                            },
                        },
                    },
                    'Doc.properties.a': { type: 'string', minLength: 1 },
                    'Doc.properties.c': {
                        type: 'object',
                        properties: { d: { $ref: '#/$defs/Doc.properties.c.properties.d' } },
                    },
                    'Doc.properties.c.properties.d': { type: 'integer' },
                    'Doc.properties.g.prefixItems.0': { const: 1 },
                },
            });
        });

        test('Converts the hoisted schemas to draft-07', () => {
            expect(draft07(importedSchema(handWritten.pointer, 'Doc'))).to.deep.equal({
                $ref: '#/definitions/Doc',
                definitions: {
                    Doc: {
                        type: 'object',
                        properties: {
                            a: { $ref: '#/definitions/Doc.properties.a' },
                            b: { $ref: '#/definitions/Doc.properties.a' },
                            c: { $ref: '#/definitions/Doc.properties.c' },
                            e: { $ref: '#/definitions/Doc.properties.c.properties.d' },
                            f: { $ref: '#/definitions/Doc.properties.c' },
                            g: {
                                type: 'array',
                                items: [{ $ref: '#/definitions/Doc.properties.g.prefixItems.0' }],
                                additionalItems: {
                                    $ref: '#/definitions/Doc.properties.g.prefixItems.0',
                                },
                            },
                        },
                    },
                    'Doc.properties.a': { type: 'string', minLength: 1 },
                    'Doc.properties.c': {
                        type: 'object',
                        properties: {
                            d: { $ref: '#/definitions/Doc.properties.c.properties.d' },
                        },
                    },
                    'Doc.properties.c.properties.d': { type: 'integer' },
                    'Doc.properties.g.prefixItems.0': { const: 1 },
                },
            });
        });

        test('Validates a recursive TypeBox schema with Ajv', () => {
            const validate = compile(importedSchema(typebox.cyclic, 'Node').toJSON());

            expect(validate({ value: 1, next: { value: 2 } })).to.equal(true);
            expect(validate({ value: 1, next: { value: '2' } })).to.equal(false);
        });

        test('Validates anchors and boolean definitions with Ajv', () => {
            const validate = compile(importedSchema(handWritten.anchor, 'Doc').toJSON());

            expect(validate({ a: 1, b: 'anything' })).to.equal(true);
            expect(validate({ c: 'anything' })).to.equal(false);
            expect(validate({ d: 1 })).to.equal(false);
        });

        test('Takes a TypeBox schema as it is', () => {
            const schema = importedSchema<Type.Static<typeof typeboxNode>>(typeboxNode, 'Doc');

            expect(schema.toJSON()).to.deep.equal({
                $ref: '#/$defs/Doc',
                $defs: documentDefinitions.cyclic('#/$defs/'),
            });
        });

        test('Types the schema as declared', () => {
            interface Node {
                value: number;
                next?: Node;
            }
            const schema = importedSchema<Node>(typebox.cyclic, 'Node');

            expectTypeOf(schema).toEqualTypeOf<ImportedSchema<Node>>();
            expectTypeOf<SchemaType<typeof schema>>().toEqualTypeOf<Node>();
            expect(schema).to.be.an.instanceOf(ImportedSchema);
        });

        test('Changes to the document do not change the schema', () => {
            const document = { type: 'object', required: ['a'] };
            const schema = importedSchema(document, 'Doc');

            document.required.push('b');
            (schema.toJSON().$defs as Record<string, { required: string[] }>).Doc!.required.push(
                'c'
            );

            expect(schema.toJSON().$defs).to.deep.equal({
                Doc: { type: 'object', required: ['a'] },
            });
        });

        test('Takes an object with no prototype', () => {
            const document = Object.assign(Object.create(null) as object, { type: 'string' });

            expect(importedSchema(document, 'Doc').toJSON().$defs).to.deep.equal({
                Doc: { type: 'string' },
            });
        });

        test('Rejects a Standard Schema, pointing to standardSchema', () => {
            expect(() => importedSchema(z.string(), 'Doc')).to.throw(
                'Imported schema "Doc": the document is a Standard Schema ("~standard"), so import it with standardSchema() instead'
            );
        });

        test('Rejects a Standard Schema that is a function, pointing to standardSchema', () => {
            // Some libraries' schemas are functions, such as ArkType's
            const source = Object.assign(() => ({}), { '~standard': sourceOf({})['~standard'] });

            expect(() => importedSchema(source, 'Doc')).to.throw(
                'Imported schema "Doc": the document is a Standard Schema ("~standard"), so import it with standardSchema() instead'
            );
        });

        for (const text of ['null', '"string"']) {
            test(`Rejects ${text}, as JSON.parse can return`, () => {
                const document = JSON.parse(text) as object;

                expect(() => importedSchema(document, 'Doc')).to.throw(
                    'Imported schema "Doc": the document is not a plain JSON object'
                );
            });
        }

        const documentFunction = (): object => ({ type: 'string' });
        const notPlain: Record<string, object> = {
            'an array': [],
            'a function': documentFunction,
            'a map': new Map([['type', 'string']]),
            'a class instance': new URL('https://example.com/schema.json'),
        };
        for (const [name, document] of Object.entries(notPlain)) {
            test(`Rejects ${name}`, () => {
                expect(() => importedSchema(document, 'Doc')).to.throw(
                    'Imported schema "Doc": the document is not a plain JSON object'
                );
            });
        }

        test('Rejects an empty name', () => {
            expect(() => importedSchema({ type: 'string' }, '')).to.throw(
                'The name of an imported schema must not be empty'
            );
        });

        test('Follows "contentSchema"', () => {
            const document = {
                type: 'string',
                contentMediaType: 'application/json',
                contentSchema: { $ref: '#/$defs/payload' },
                $defs: { payload: { type: 'object' } },
            };

            expect(importedSchema(document, 'Doc').toJSON().$defs).to.deep.equal({
                Doc: {
                    type: 'string',
                    contentMediaType: 'application/json',
                    contentSchema: { $ref: '#/$defs/Doc.payload' },
                },
                'Doc.payload': { type: 'object' },
            });
            expect(draft07(importedSchema(document, 'Doc')).definitions).to.deep.equal({
                Doc: {
                    type: 'string',
                    contentMediaType: 'application/json',
                    contentSchema: { $ref: '#/definitions/Doc.payload' },
                },
                'Doc.payload': { type: 'object' },
            });
        });

        test('Resolves a pointer as written when only that reading is in the document', () => {
            expect(
                importedSchema({ $ref: '#/$defs/a%2Fb', $defs: { 'a%2Fb': {} } }, 'Doc').toJSON()
                    .$defs
            ).to.deep.equal({ Doc: { $ref: '#/$defs/Doc.a%252Fb' }, 'Doc.a%2Fb': {} });
        });

        test('Resolves a pointer percent-decoded when only that reading is in the document', () => {
            expect(
                importedSchema({ $ref: '#/$defs/a%20b', $defs: { 'a b': {} } }, 'Doc').toJSON()
                    .$defs
            ).to.deep.equal({ Doc: { $ref: '#/$defs/Doc.a%20b' }, 'Doc.a b': {} });
        });

        test('Resolves a fragment against a URN "$id"', () => {
            expect(
                importedSchema(
                    {
                        $id: 'urn:example:root',
                        properties: { a: { $ref: '#/$defs/text' } },
                        $defs: { text: { type: 'string' } },
                    },
                    'Doc'
                ).toJSON().$defs
            ).to.deep.equal({
                Doc: { properties: { a: { $ref: '#/$defs/Doc.text' } } },
                'Doc.text': { type: 'string' },
            });
        });

        test('Can not be serialized for OpenAPI 3.0', () => {
            const schema = importedSchema(typebox.cyclic, 'Node');

            expect(() => schema.toJSON({ openApi30: true })).to.throw(
                'Imported schema "Node" is a draft 2020-12 document, which can\'t be serialized for OpenAPI 3.0. Import it from a Standard JSON Schema source that serves "openapi-3.0" (standardSchema) instead.'
            );
        });

        const rejected: Record<string, [Record<string, unknown>, string]> = {
            'two TypeBox schemas with one "$id"': [
                typebox.twoNodes,
                '"$id": "Node" at "#/properties/b/$defs/Node" is already used at "#/properties/a/$defs/Node"',
            ],
            'a dangling TypeBox reference': [
                typebox.dangling,
                '"$ref": "Missing" at "#/properties/a" does not resolve to a schema in the document',
            ],
            'a reference to another document': [
                handWritten.external,
                '"$ref": "https://example.com/other.json#/$defs/a" at "#/properties/a" does not resolve to a schema in the document',
            ],
            'a dynamic reference': [
                handWritten.dynamicRef,
                '"$dynamicAnchor" at "#" is not supported',
            ],
            'a nested dynamic reference': [
                { items: { $dynamicRef: '#node' } },
                '"$dynamicRef" at "#/items" is not supported',
            ],
            'a recursive anchor': [
                { items: { $recursiveAnchor: true } },
                '"$recursiveAnchor" at "#/items" is not supported',
            ],
            'a recursive reference': [
                { items: { $recursiveRef: '#' } },
                '"$recursiveRef" at "#/items" is not supported',
            ],
            'a vocabulary': [
                { items: { $vocabulary: {} } },
                '"$vocabulary" at "#/items" is not supported',
            ],
            'another dialect': [
                { $schema: 'https://json-schema.org/draft/2019-09/schema', type: 'string' },
                '"$schema": "https://json-schema.org/draft/2019-09/schema" at "#" is not the "draft-2020-12" dialect',
            ],
            'an "$id" with a fragment': [
                { $defs: { a: { $id: 'a#b' } } },
                '"$id": "a#b" at "#/$defs/a" is not a URI without a fragment',
            ],
            'an "$id" that is not a URI': [
                { $id: 'https://[' },
                '"$id": "https://[" at "#" is not a URI without a fragment',
            ],
            'a "$ref" that is not a URI': [
                { $ref: 'https://[' },
                '"$ref": "https://[" at "#" does not resolve to a schema in the document',
            ],
            'a "$ref" that is not a string': [
                { not: { $ref: 5 } },
                '"$ref" at "#/not" is not a string',
            ],
            'an "$id" that is not a string': [{ $id: 5 }, '"$id" at "#" is not a string'],
            'an "$anchor" that is not a string': [
                { items: { $anchor: null } },
                '"$anchor" at "#/items" is not a string',
            ],
            'a pointer that reads as two schemas': [
                {
                    $ref: '#/$defs/a%20b',
                    $defs: { 'a b': { type: 'string' }, 'a%20b': { type: 'number' } },
                },
                '"$ref": "#/$defs/a%20b" at "#" is ambiguous: as written it refers to "#/$defs/a%20b", percent-decoded to "#/$defs/a b"',
            ],
            'an anchor that is not in the document': [
                { $ref: '#missing' },
                '"$ref": "#missing" at "#" does not resolve to a schema in the document',
            ],
            'an anchor used twice': [
                { $defs: { a: { $anchor: 'x' }, b: { $anchor: 'x' } } },
                '"$anchor": "x" at "#/$defs/b" is already used at "#/$defs/a"',
            ],
            'a reference to something other than a schema': [
                { properties: { a: { type: 'string' }, b: { $ref: '#/properties/a/type' } } },
                '"$ref": "#/properties/a/type" at "#/properties/b" does not resolve to a schema in the document',
            ],
            'a pointer that reads as no schema either way': [
                { $ref: '#/$defs/a%2Fb', $defs: { a: {} } },
                '"$ref": "#/$defs/a%2Fb" at "#" does not resolve to a schema in the document',
            ],
            'two schemas that would share a name': [
                {
                    properties: {
                        a: {},
                        b: { $ref: '#/properties/a' },
                        c: { $ref: '#/$defs/properties.a' },
                    },
                    $defs: { 'properties.a': {} },
                },
                'The name "Doc.properties.a" for the schema at "#/$defs/properties.a" is already used at "#/properties/a"',
            ],
            'a subschema that is not a schema': [
                { properties: { 'a/b': 5 } },
                '"#/properties/a~1b" is not a schema',
            ],
            'a null subschema': [
                { properties: { 'a~b': null } },
                '"#/properties/a~0b" is not a schema',
            ],
            'a keyword that should hold a list of schemas': [
                { anyOf: { type: 'string' } },
                '"#/anyOf" is not a list of schemas',
            ],
            'a reference under a keyword that is not followed': [
                { dependencies: { a: { $ref: '#/$defs/b' } }, $defs: { b: {} } },
                '"$ref" at "#/dependencies/a" is inside "dependencies", which is not a keyword whose schemas are followed',
            ],
            'a reference in an extension keyword': [
                { 'x-nested': [{ deep: { $ref: '#' } }] },
                '"$ref" at "#/x-nested/0/deep" is inside "x-nested", which is not a keyword whose schemas are followed',
            ],
            'a reference after other values in an extension keyword': [
                { 'x-nested': { a: 1, b: { $ref: '#' } } },
                '"$ref" at "#/x-nested/b" is inside "x-nested", which is not a keyword whose schemas are followed',
            ],
            'a "$ref" key in an extension keyword that holds data': [
                { 'x-example': { $ref: 'just data' } },
                '"$ref" at "#/x-example" is inside "x-example", which is not a keyword whose schemas are followed',
            ],
            'a dynamic reference in an extension keyword': [
                { 'x-nested': { $dynamicRef: '#node' } },
                '"$dynamicRef" at "#/x-nested" is inside "x-nested", which is not a keyword whose schemas are followed',
            ],
            'a dynamic reference in "contentSchema"': [
                { contentSchema: { $dynamicRef: '#node' } },
                '"$dynamicRef" at "#/contentSchema" is not supported',
            ],
            'a discriminator mapping': [
                {
                    oneOf: [{ $ref: '#/$defs/a' }],
                    discriminator: { propertyName: 'k', mapping: { a: '#/$defs/a' } },
                    $defs: { a: {} },
                },
                '"mapping" at "#/discriminator" is inside "discriminator", which is not a keyword whose schemas are followed',
            ],
            'a keyword that should hold schemas by name': [
                { not: { properties: [] } },
                '"#/not/properties" is not schemas by name',
            ],
        };
        test('Keeps a "$ref" key in data as is', () => {
            const data = { $ref: '#/$defs/a' };
            const document = {
                const: data,
                default: data,
                enum: [data],
                example: data,
                examples: [data],
            };

            expect(importedSchema(document, 'Doc').toJSON().$defs).to.deep.equal({
                Doc: document,
            });
        });

        test('Resolves a "#" in a fragment as written', () => {
            const document = { $ref: '#/$defs/a#b', $defs: { 'a#b': { type: 'string' } } };

            expect(importedSchema(document, 'Doc').toJSON().$defs).to.deep.equal({
                Doc: { $ref: '#/$defs/Doc.a%23b' },
                'Doc.a#b': { type: 'string' },
            });
        });

        test('Keeps extension keywords, and a discriminator without a mapping, as they are', () => {
            const document = {
                oneOf: [{ type: 'string' }],
                discriminator: { propertyName: 'kind' },
                'x-extension': { mapping: { a: null }, list: [null, 1] },
            };

            expect(importedSchema(document, 'Doc').toJSON().$defs).to.deep.equal({
                Doc: document,
            });
        });

        for (const [name, [document, message]] of Object.entries(rejected)) {
            test(`Rejects ${name}`, () => {
                expect(() => importedSchema(document, 'Doc'))
                    .to.throw(Error)
                    .with.property('message', `Imported schema "Doc": ${message}`);
            });
        }
    });

    suite('Embedding', () => {
        // Imported in a hook rather than when the suite loads, where a failure would stop every suite
        const withNode = before(() => ({
            node: importedSchema<{ value: number }>(typebox.cyclic, 'Node'),
        }));
        const nodeDefinitions = {
            Node: { $ref: '#/$defs/Node.Node' },
            'Node.Node': {
                type: 'object',
                required: ['value'],
                properties: { value: { type: 'number' }, next: { $ref: '#/$defs/Node.Node' } },
            },
        };

        withNode.test('The same import at two depths is defined once', ({ node }) => {
            const schema = objectSchema({
                properties: {
                    head: node,
                    lists: arraySchema(objectSchema({ properties: { first: node } })),
                },
            });

            expect(schema.toJSON()).to.deep.equal({
                type: 'object',
                properties: {
                    head: { $ref: '#/$defs/Node' },
                    lists: {
                        type: 'array',
                        items: {
                            type: 'object',
                            properties: { first: { $ref: '#/$defs/Node' } },
                        },
                    },
                },
                $defs: nodeDefinitions,
            });
        });

        test('Two imports of the same document under one name are one definition', () => {
            const schema = objectSchema({
                properties: {
                    a: importedSchema(typebox.cyclic, 'Node'),
                    b: importedSchema(structuredClone(typebox.cyclic), 'Node'),
                },
            });

            expect(schema.toJSON()).to.deep.equal({
                type: 'object',
                properties: { a: { $ref: '#/$defs/Node' }, b: { $ref: '#/$defs/Node' } },
                $defs: nodeDefinitions,
            });
        });

        test('Two imports of one source under one name are one definition', () => {
            const source = sourceOf(zod.metaInner);
            const schema = objectSchema({
                properties: { a: standardSchema(source, 'Zod'), b: standardSchema(source, 'Zod') },
            });

            expect(components([schema], { openApi30: true })).to.deep.equal(
                zodDefinitions.metaInner('#/components/schemas/')
            );
        });

        withNode.test('Imports of different documents under one name are rejected', ({ node }) => {
            const schema = objectSchema({
                properties: { a: node, b: importedSchema(typebox.otherCyclic, 'Node') },
            });

            expect(() => schema.toJSON()).to.throw(
                'Different schemas are defined with the same name: "Node.Node"'
            );
        });

        withNode.test(
            'Different documents get definitions of their own under different names',
            ({ node }) => {
                const schema = objectSchema({
                    properties: { a: node, b: importedSchema(typebox.otherCyclic, 'Label') },
                });

                expect(schema.toJSON().$defs).to.deep.equal({
                    ...nodeDefinitions,
                    Label: { $ref: '#/$defs/Label.Node' },
                    'Label.Node': {
                        type: 'object',
                        required: ['label', 'children'],
                        properties: {
                            label: { type: 'string' },
                            children: { type: 'array', items: { $ref: '#/$defs/Label.Node' } },
                        },
                    },
                });
            }
        );

        withNode.test('An import after a definition of the same name is rejected', ({ node }) => {
            const schema = objectSchema({
                properties: { a: stringSchema().define('Node'), b: node },
            });

            expect(() => schema.toJSON()).to.throw(
                'Different schemas are defined with the same name: "Node"'
            );
        });

        withNode.test('A definition after an import of the same name is rejected', ({ node }) => {
            const schema = objectSchema({
                properties: { a: node, b: stringSchema().define('Node.Node') },
            });

            expect(() => schema.toJSON()).to.throw(
                'Different schemas are defined with the same name: "Node.Node"'
            );
        });

        test('A definition with the same JSON as an import of its name is rejected', () => {
            const schema = objectSchema({
                properties: {
                    a: objectSchema().define('Doc'),
                    b: importedSchema({ type: 'object' }, 'Doc'),
                },
            });

            expect(() => schema.toJSON()).to.throw(
                'Different schemas are defined with the same name: "Doc"'
            );
        });

        withNode.test('Is defined beside a recursive definition that uses it', ({ node }) => {
            interface Tree {
                payload?: { value: number };
                children?: Tree[];
            }
            const tree = defineRecursive<Tree>('Tree', self =>
                objectSchema({ properties: { payload: node, children: arraySchema(self) } })
            );

            expect(tree.toJSON()).to.deep.equal({
                $ref: '#/$defs/Tree',
                $defs: {
                    ...nodeDefinitions,
                    Tree: {
                        type: 'object',
                        properties: {
                            payload: { $ref: '#/$defs/Node' },
                            children: { type: 'array', items: { $ref: '#/$defs/Tree' } },
                        },
                    },
                },
            });
        });

        withNode.test(
            'An import named as the recursive definition around it is rejected',
            ({ node }) => {
                const tree = defineRecursive<unknown>('Node', () =>
                    objectSchema({ properties: { payload: node } })
                );

                expect(() => tree.toJSON()).to.throw(
                    'Different schemas are defined with the same name: "Node"'
                );
            }
        );

        withNode.test('Is defined again where a definition that uses it is reused', ({ node }) => {
            const holder = objectSchema({ properties: { node } }).define('Holder');
            const schema = objectSchema({
                properties: { a: holder, b: arraySchema(holder) },
            });

            expect(schema.toJSON()).to.deep.equal({
                type: 'object',
                properties: {
                    a: { $ref: '#/$defs/Holder' },
                    b: { type: 'array', items: { $ref: '#/$defs/Holder' } },
                },
                $defs: {
                    ...nodeDefinitions,
                    Holder: { type: 'object', properties: { node: { $ref: '#/$defs/Node' } } },
                },
            });
        });

        test('A nullable schema composed with an import keeps null, as the import may accept it', () => {
            const schema = objectSchema()
                .nullable()
                .allOf(importedSchema<Record<string, unknown> | null>({ minProperties: 1 }, 'Doc'));

            expect(schema.toJSON()).to.deep.equal({
                type: ['object', 'null'],
                allOf: [{ $ref: '#/$defs/Doc' }],
                $defs: { Doc: { minProperties: 1 } },
            });
        });

        test('Follows a custom definitions path through components()', () => {
            const schema = objectSchema({
                properties: { user: standardSchema(sourceOf(zod.metaInner), 'Zod') },
            });
            const definitionsPath = '#/components/x-schemas/';

            expect(schema.toJSON({ definitionsPath })).to.deep.equal({
                type: 'object',
                properties: { user: { $ref: '#/components/x-schemas/Zod' } },
            });
            expect(components([schema], { definitionsPath })).to.deep.equal(
                zodDefinitions.metaInner(definitionsPath)
            );
        });
    });
});
