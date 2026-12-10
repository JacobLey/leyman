/* eslint-disable @typescript-eslint/no-magic-numbers, unicorn/max-nested-calls -- Schemas written as the library's documentation writes them */
import * as z from 'zod/mini';

const user = z.strictObject({
    // A template literal types the prefix, where `z.startsWith()` leaves it `string`
    id: z.templateLiteral(['usr_', z.string()]),
    email: z.email(),
    name: z.string().check(z.minLength(1), z.maxLength(100)),
    nickname: z.optional(z.nullable(z.string())),
    age: z.optional(z.int().check(z.minimum(0))),
    createdAt: z.iso.datetime(),
    // eslint-disable-next-line require-unicode-regexp, regexp/require-unicode-regexp, regexp/require-unicode-sets-regexp -- Valibot can't emit a RegExp with flags, so no library is given one
    tags: z.array(z.string().check(z.regex(/^[a-z]+$/))).check(z.maxLength(10)),
});

const pair = z.tuple([z.string(), z.number()]);

const shape = z.discriminatedUnion('kind', [
    z.strictObject({ kind: z.literal('circle'), radius: z.number() }),
    z.strictObject({ kind: z.literal('square'), side: z.number() }),
]);

const tree = z.strictObject({
    value: z.number(),
    get children() {
        return z.array(tree);
    },
});

const schemas = { user, pair, shape, tree };

/**
 * Each schema's inferred type.
 */
export interface Types {
    user: z.output<typeof user>;
    pair: z.output<typeof pair>;
    shape: z.output<typeof shape>;
    tree: z.output<typeof tree>;
}

/**
 * A schema as JSON Schema 2020-12.
 *
 * @param id - which schema
 * @returns its JSON Schema
 */
export const jsonSchema = (id: keyof typeof schemas): unknown => z.toJSONSchema(schemas[id]);

/**
 * Every schema registered under its id, the form `z.toJSONSchema()` takes to emit several schemas that reference each
 * other (https://zod.dev/json-schema#registries). A registry of its own, since the global one is shared with every
 * other module using Zod.
 */
const registry = z.registry<{ id: string }>();
for (const [id, schema] of Object.entries(schemas)) {
    registry.add(schema, { id });
}

/**
 * Every schema as OpenAPI 3.0, from the registry, with each reference pointing at its schema in `components.schemas`.
 * Zod writes that URI as each schema's `$id` as well.
 *
 * @returns what goes in `components.schemas`, each schema under its id
 */
export const openApi30 = (): Record<string, unknown> =>
    z.toJSONSchema(registry, {
        target: 'openapi-3.0',
        uri: id => `#/components/schemas/${id}`,
    }).schemas;
