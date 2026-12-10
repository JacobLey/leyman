/* eslint-disable @typescript-eslint/no-magic-numbers -- Schemas written as the library's documentation writes them */
import type { SchemaType } from 'juniper';
import {
    arraySchema,
    components,
    defineRecursive,
    enumSchema,
    mergeSchema,
    numberSchema,
    objectSchema,
    stringSchema,
    tupleSchema,
} from 'juniper';

const user = objectSchema({
    properties: {
        id: stringSchema().startsWith('usr_'),
        email: stringSchema({ format: 'email' }),
        name: stringSchema({ minLength: 1, maxLength: 100 }),
        nickname: stringSchema().nullable(),
        age: numberSchema({ type: 'integer', minimum: 0 }),
        createdAt: stringSchema({ format: 'date-time' }),
        tags: arraySchema(stringSchema({ pattern: '^[a-z]+$' })).maxItems(10),
    },
    required: ['id', 'email', 'name', 'createdAt', 'tags'],
    additionalProperties: false,
});

const pair = tupleSchema().prefixItem(stringSchema()).prefixItem(numberSchema());

const shape = mergeSchema().oneOf([
    objectSchema({
        properties: { kind: enumSchema({ enum: ['circle'] as const }), radius: numberSchema() },
        required: ['kind', 'radius'],
        additionalProperties: false,
    }),
    objectSchema({
        properties: { kind: enumSchema({ enum: ['square'] as const }), side: numberSchema() },
        required: ['kind', 'side'],
        additionalProperties: false,
    }),
]);

/**
 * A recursive schema's type is declared, since TypeScript can't infer it from a builder that uses itself.
 */
interface Tree {
    value: number;
    children: Tree[];
}

const tree = defineRecursive<Tree>('Tree', self =>
    objectSchema({
        properties: { value: numberSchema(), children: arraySchema(self) },
        required: ['value', 'children'],
        additionalProperties: false,
    })
);

const schemas = { user, pair, shape, tree };

/**
 * Each schema's inferred type.
 */
export interface Types {
    user: SchemaType<typeof user>;
    pair: SchemaType<typeof pair>;
    shape: SchemaType<typeof shape>;
    tree: SchemaType<typeof tree>;
}

/**
 * A schema as JSON Schema 2020-12.
 *
 * @param id - which schema
 * @returns its JSON Schema
 */
export const jsonSchema = (id: keyof typeof schemas): unknown => schemas[id].toJSON();

/**
 * Every schema as OpenAPI 3.0, with the definitions they reference.
 *
 * @returns what goes in `components.schemas`, each schema under its id
 */
export const openApi30 = (): Record<string, unknown> => ({
    ...components(Object.values(schemas), { openApi30: true }),
    user: user.toJSON({ openApi30: true }),
    pair: pair.toJSON({ openApi30: true }),
    shape: shape.toJSON({ openApi30: true }),
    tree: tree.toJSON({ openApi30: true }),
});
