import type { ValidateFunction } from 'ajv';
import type { NestableSchema } from 'juniper';
import { Ajv2020 } from 'ajv/dist/2020.js';
import * as fc from 'fast-check';
import { Type } from 'typebox';
import { Value } from 'typebox/value';
import { z } from 'zod';
import { expect } from '@leyman/expect';
import { arraySchema, customSchema, importedSchema, objectSchema, standardSchema } from 'juniper';
import { makeArbitrary } from 'juniper-arbitrary';
import { makeValidator } from 'juniper-validator';
import { suite, test } from 'mocha-chain';

const options = { numRuns: 100, seed: 42 };

/**
 * A schema imported into Juniper, and how the library it came from checks a value.
 */
interface Imported {
    readonly schema: NestableSchema<unknown>;
    readonly accepts: (value: unknown) => boolean;
}

const fromZod = (source: z.ZodType, libraryOptions?: Record<string, unknown>): Imported => ({
    schema: standardSchema(source, 'Imported', { ...(libraryOptions && { libraryOptions }) }),
    accepts: value => source.safeParse(value).success,
});

const fromTypeBox = (source: Type.TSchema): Imported => ({
    schema: importedSchema(source, 'Imported'),
    accepts: value => Value.Check(source, value),
});

// Not strict, which rejects the `$anchor` these documents may use
const ajv = new Ajv2020({ strict: false });
const fromDocument = (document: Record<string, unknown>): Imported => ({
    schema: importedSchema(document, 'Imported'),
    accepts: ajv.compile(document),
});

interface Category {
    name: string;
    children: Category[];
}
const category: z.ZodType<Category> = z.object({
    name: z.string(),
    get children() {
        return z.array(category);
    },
});
const user = z.object({ id: z.string() }).meta({ id: 'User' });
const email = z.string().min(3);

const imports: Readonly<Record<string, Imported>> = {
    'a Zod schema that contains itself': fromZod(category),
    'a recursive Zod schema used twice': fromZod(z.object({ top: category, other: category })),
    'a Zod schema reused by reference': fromZod(z.object({ a: email, b: email }), {
        reused: 'ref',
    }),
    'a Zod schema with an id': fromZod(user),
    'a Zod schema that uses one with an id': fromZod(
        z.object({ owner: user, members: z.array(user) })
    ),
    'Zod ids that need escaping in a reference': fromZod(
        z.object({
            a: z.string().meta({ id: 'My Type' }),
            b: z.number().meta({ id: '50%' }),
            c: z.boolean().meta({ id: 'ü.x' }),
            d: z.string().max(5).meta({ id: 'a/b~c' }),
        })
    ),
    'a TypeBox Cyclic': fromTypeBox(
        Type.Cyclic(
            {
                Node: Type.Object({
                    value: Type.Number(),
                    next: Type.Optional(Type.Ref('Node')),
                }),
            },
            'Node'
        )
    ),
    'a document that references schemas outside "$defs"': fromDocument({
        type: 'object',
        properties: {
            a: { type: 'string', minLength: 1 },
            b: { $ref: '#/properties/a' },
            c: { type: 'object', properties: { d: { type: 'integer' } } },
            e: { $ref: '#/properties/c/properties/d' },
            f: { $ref: '#/properties/c' },
        },
    }),
    'a document with a nested "$id"': fromDocument({
        $id: 'https://example.com/schemas/order',
        type: 'object',
        properties: {
            billing: { $ref: 'address' },
            zip: { $ref: 'https://example.com/schemas/address#/$defs/zip' },
            previous: { $ref: 'https://example.com/schemas/order' },
        },
        $defs: {
            address: {
                $id: 'address',
                type: 'object',
                properties: { zip: { $ref: '#/$defs/zip' } },
                $defs: { zip: { type: 'string', maxLength: 5 } },
            },
        },
    }),
    'a document with an anchor': fromDocument({
        type: 'object',
        properties: { a: { $ref: '#item' }, b: { $ref: '#/$defs/always' } },
        $defs: { item: { $anchor: 'item', type: 'number' }, always: true },
    }),
};

/**
 * Compile a document with an Ajv instance of its own, as documents may share an `$id`.
 *
 * @param document - JSON Schema document
 * @returns validator
 */
const compileAlone = (document: object): ValidateFunction => {
    const alone = new Ajv2020({ strict: false });
    return alone.compile(document);
};

/**
 * A JSON Schema document, and values it rejects.
 */
interface Differential {
    readonly document: Record<string, unknown>;
    readonly invalid: readonly unknown[];
}

/**
 * Documents whose references only resolve against their own root, to compare with Ajv once nested.
 */
const differentials: Readonly<Record<string, Differential>> = {
    '"$id"-relative references': {
        document: {
            $id: 'https://example.com/root',
            type: 'object',
            properties: { a: { $ref: 'child' }, b: { $ref: 'https://example.com/child' } },
            $defs: { child: { $id: 'child', type: 'string', maxLength: 3 } },
        },
        invalid: [{ a: 1 }, { b: 'long' }, 'a'],
    },
    '"#" inside a nested resource': {
        document: {
            type: 'object',
            properties: { a: { $ref: 'https://example.com/tree' } },
            $defs: {
                tree: {
                    $id: 'https://example.com/tree',
                    type: 'object',
                    properties: { label: { $ref: '#/$defs/label' }, next: { $ref: '#' } },
                    $defs: { label: { type: 'string' } },
                },
                label: { type: 'number' },
            },
        },
        invalid: [{ a: { label: 1 } }, { a: { next: { label: 1 } } }, { a: { next: 1 } }],
    },
    'an anchor': {
        document: {
            type: 'object',
            properties: { a: { $ref: '#item' } },
            $defs: { item: { $anchor: 'item', type: 'number' } },
        },
        invalid: [{ a: 'one' }, { a: null }],
    },
    'an anchor inside a nested resource': {
        document: {
            type: 'object',
            properties: { a: { $ref: 'https://example.com/inner#item' }, b: { $ref: '#item' } },
            $defs: {
                inner: {
                    $id: 'https://example.com/inner',
                    $defs: { item: { $anchor: 'item', type: 'string' } },
                },
                item: { $anchor: 'item', type: 'number' },
            },
        },
        invalid: [{ a: 1 }, { b: 'one' }],
    },
    'boolean definitions': {
        document: {
            type: 'object',
            properties: { no: { $ref: '#/$defs/no' }, yes: { $ref: '#/$defs/yes' } },
            $defs: { no: false, yes: true },
        },
        invalid: [{ no: 1 }, { no: null, yes: 1 }],
    },
    'a reference to an ancestor': {
        document: {
            type: 'object',
            properties: {
                next: {
                    type: 'object',
                    properties: {
                        value: { type: 'integer' },
                        next: { $ref: '#/properties/next' },
                    },
                },
            },
        },
        invalid: [{ next: { value: 'a' } }, { next: { next: { value: 1.5 } } }, { next: 1 }],
    },
    'a reference to the root': {
        document: {
            type: 'object',
            properties: { value: { type: 'string' }, child: { $ref: '#' } },
            required: ['value'],
        },
        invalid: [{}, { value: 'a', child: {} }, { value: 'a', child: { value: 1 } }],
    },
    'an escaped pointer': {
        document: {
            type: 'object',
            properties: { a: { $ref: '#/$defs/a~1b~0c' } },
            $defs: { 'a/b~c': { type: 'string' } },
        },
        invalid: [{ a: 1 }],
    },
    'a percent-encoded pointer': {
        document: {
            type: 'object',
            properties: { a: { $ref: '#/$defs/a%20b%25' }, b: { $ref: '#/$defs/%C3%A9' } },
            $defs: { 'a b%': { type: 'string' }, é: { type: 'boolean' } },
        },
        invalid: [{ a: 1 }, { b: 'yes' }],
    },
    'a "$ref" with siblings': {
        document: {
            type: 'object',
            properties: { a: { $ref: '#/$defs/short', type: 'string', minLength: 1 } },
            $defs: { short: { maxLength: 3 } },
        },
        invalid: [{ a: '' }, { a: 'long' }, { a: 1 }],
    },
    'a root "$ref" with siblings': {
        document: {
            $ref: '#/$defs/object',
            required: ['a'],
            $defs: { object: { type: 'object', properties: { a: { type: 'string' } } } },
        },
        invalid: [{}, { a: 1 }, 'a'],
    },
    '"unevaluatedProperties" across a "$ref"': {
        document: {
            $ref: '#/$defs/object',
            unevaluatedProperties: false,
            $defs: { object: { type: 'object', properties: { a: { type: 'string' } } } },
        },
        invalid: [{ b: 1 }, { a: 1 }],
    },
    'properties named "$defs" and "$id"': {
        document: {
            type: 'object',
            properties: {
                $defs: { type: 'string' },
                $id: { type: 'number' },
                a: { $ref: '#/properties/$defs' },
            },
        },
        invalid: [{ $defs: 1 }, { $id: 'a' }, { a: 1 }],
    },
    '"contentSchema"': {
        document: {
            type: 'object',
            properties: {
                a: {
                    type: 'string',
                    contentMediaType: 'application/json',
                    contentSchema: { $ref: '#/$defs/payload' },
                },
            },
            $defs: { payload: { type: 'object' } },
        },
        invalid: [{ a: 1 }],
    },
    'references into "prefixItems"': {
        document: {
            type: 'array',
            prefixItems: [{ type: 'string' }],
            items: { $ref: '#/prefixItems/0' },
        },
        invalid: [[1], ['a', 1], {}],
    },
    '"patternProperties" and "dependentSchemas"': {
        document: {
            type: 'object',
            patternProperties: { '^a': { $ref: '#/$defs/text' } },
            dependentSchemas: { a: { $ref: '#/$defs/needsB' } },
            $defs: { text: { type: 'string' }, needsB: { required: ['b'] } },
        },
        invalid: [{ a: 'x' }, { ab: 1, b: 1 }],
    },
    '"if", "then" and "else"': {
        document: {
            if: { $ref: '#/$defs/object' },
            // eslint-disable-next-line unicorn/no-thenable -- The JSON Schema keyword
            then: { required: ['a'] },
            else: { $ref: '#/$defs/number' },
            $defs: { object: { type: 'object' }, number: { type: 'number' } },
        },
        invalid: [{}, 'a', null],
    },
    'a chain of references': {
        document: {
            $ref: '#/$defs/a',
            $defs: { a: { $ref: '#/$defs/b' }, b: { $ref: '#/$defs/c' }, c: { type: 'string' } },
        },
        invalid: [1, null, {}],
    },
    '"definitions" and a URN "$id"': {
        document: {
            $id: 'urn:example:root',
            type: 'object',
            properties: { a: { $ref: '#/definitions/text' }, b: { $ref: 'urn:example:number' } },
            definitions: {
                text: { type: 'string' },
                number: { $id: 'urn:example:number', type: 'number' },
            },
        },
        invalid: [{ a: 1 }, { b: 'a' }],
    },
};

suite('Imported schemas', () => {
    for (const [name, { schema, accepts }] of Object.entries(imports)) {
        test(`Accepts what ${name} accepts, nested in a Juniper schema`, async () => {
            const document = objectSchema({
                properties: { item: schema, list: arraySchema(schema) },
                required: ['item', 'list'],
            });
            const validator = makeValidator(document);

            await fc.assert(
                fc.asyncProperty(makeArbitrary(document), value => {
                    expect(validator.is(value)).to.equal(true);
                    expect([value.item, ...value.list].map(item => accepts(item))).to.not.include(
                        false
                    );
                }),
                options
            );
        });
    }

    suite('Accept and reject what Ajv does with the original document', () => {
        for (const [name, { document, invalid }] of Object.entries(differentials)) {
            const isOriginalValid = compileAlone(document);
            const nested = objectSchema({
                properties: { item: importedSchema(document, 'Imported') },
                required: ['item'],
            });
            const isNestedValid = compileAlone(nested.toJSON());
            const isValidNested = (value: unknown): boolean => isNestedValid({ item: value });

            test(`${name}: values of the nested schema`, async () => {
                await fc.assert(
                    fc.asyncProperty(makeArbitrary(nested), ({ item }) => {
                        expect(isOriginalValid(item)).to.equal(true);
                        expect(isValidNested(item)).to.equal(true);
                    }),
                    options
                );
            });

            test(`${name}: values of the original document`, async () => {
                await fc.assert(
                    fc.asyncProperty(makeArbitrary(customSchema(document)), value => {
                        expect(isOriginalValid(value)).to.equal(true);
                        expect(isValidNested(value)).to.equal(true);
                    }),
                    options
                );
            });

            test(`${name}: invalid values`, () => {
                expect(invalid.map(value => isOriginalValid(value))).to.not.include(true);
                expect(invalid.map(value => isValidNested(value))).to.not.include(true);
            });
        }
    });

    test('Rejects what the library rejects', () => {
        const validator = makeValidator(
            objectSchema({ properties: { item: imports['a TypeBox Cyclic']!.schema } })
        );

        expect(validator.is({ item: { value: 1, next: { value: 2 } } })).to.equal(true);
        expect(validator.is({ item: { value: 1, next: { value: '2' } } })).to.equal(false);
    });

    test('Keeps two TypeBox schemas with the same "$id" apart', () => {
        const node = (value: Type.TSchema): Type.TSchema =>
            Type.Cyclic(
                { Node: Type.Object({ value, next: Type.Optional(Type.Ref('Node')) }) },
                'Node'
            );
        const validator = makeValidator(
            objectSchema({
                properties: {
                    numbers: importedSchema(node(Type.Number()), 'Numbers'),
                    strings: importedSchema(node(Type.String()), 'Strings'),
                },
            })
        );

        expect(validator.is({ numbers: { value: 1 }, strings: { value: 'a' } })).to.equal(true);
        expect(validator.is({ numbers: { value: 'a' } })).to.equal(false);
        expect(validator.is({ strings: { value: 1 } })).to.equal(false);
    });
});
