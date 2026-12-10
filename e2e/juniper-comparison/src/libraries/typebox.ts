/* eslint-disable @typescript-eslint/no-magic-numbers, unicorn/max-nested-calls -- Schemas written as the library's documentation writes them */
import type { Static } from 'typebox';
import { Type } from 'typebox';

const user = Type.Object(
    {
        // TypeBox has no starts-with check: a template literal is how it types a prefix
        // eslint-disable-next-line no-template-curly-in-string -- TypeBox's syntax for a template literal type
        id: Type.TemplateLiteral('usr_${string}'),
        email: Type.String({ format: 'email' }),
        name: Type.String({ minLength: 1, maxLength: 100 }),
        nickname: Type.Optional(Type.Union([Type.String(), Type.Null()])),
        age: Type.Optional(Type.Integer({ minimum: 0 })),
        createdAt: Type.String({ format: 'date-time' }),
        tags: Type.Array(Type.String({ pattern: '^[a-z]+$' }), { maxItems: 10 }),
    },
    { additionalProperties: false }
);

const pair = Type.Tuple([Type.String(), Type.Number()]);

const shape = Type.Union([
    Type.Object(
        { kind: Type.Literal('circle'), radius: Type.Number() },
        { additionalProperties: false }
    ),
    Type.Object(
        { kind: Type.Literal('square'), side: Type.Number() },
        { additionalProperties: false }
    ),
]);

const tree = Type.Cyclic(
    {
        Tree: Type.Object(
            { value: Type.Number(), children: Type.Array(Type.Ref('Tree')) },
            { additionalProperties: false }
        ),
    },
    'Tree'
);

const schemas = { user, pair, shape, tree };

/**
 * Each schema's inferred type.
 */
export interface Types {
    user: Static<typeof user>;
    pair: Static<typeof pair>;
    shape: Static<typeof shape>;
    tree: Static<typeof tree>;
}

/**
 * A schema as JSON Schema: a TypeBox type is its JSON Schema.
 *
 * @param id - which schema
 * @returns its JSON Schema
 */
export const jsonSchema = (id: keyof typeof schemas): unknown => schemas[id];
