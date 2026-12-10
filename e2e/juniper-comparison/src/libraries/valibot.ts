/* eslint-disable @typescript-eslint/no-magic-numbers, unicorn/max-nested-calls -- Schemas written as the library's documentation writes them */
import { toJsonSchema, toJsonSchemaDefs } from '@valibot/to-json-schema';
import * as v from 'valibot';

const user = v.strictObject({
    id: v.pipe(v.string(), v.startsWith('usr_')),
    email: v.pipe(v.string(), v.email()),
    name: v.pipe(v.string(), v.minLength(1), v.maxLength(100)),
    nickname: v.optional(v.nullable(v.string())),
    age: v.optional(v.pipe(v.number(), v.integer(), v.minValue(0))),
    createdAt: v.pipe(v.string(), v.isoTimestamp()),
    // eslint-disable-next-line require-unicode-regexp, regexp/require-unicode-regexp, regexp/require-unicode-sets-regexp -- Valibot can't emit a RegExp with flags, so no library is given one
    tags: v.pipe(v.array(v.pipe(v.string(), v.regex(/^[a-z]+$/))), v.maxLength(10)),
});

const pair = v.strictTuple([v.string(), v.number()]);

const shape = v.variant('kind', [
    v.strictObject({ kind: v.literal('circle'), radius: v.number() }),
    v.strictObject({ kind: v.literal('square'), side: v.number() }),
]);

/**
 * A recursive schema's type is declared, since TypeScript can't infer it from a schema that uses itself.
 */
interface Tree {
    value: number;
    children: Tree[];
}

const tree: v.GenericSchema<Tree> = v.strictObject({
    value: v.number(),
    children: v.array(v.lazy(() => tree)),
});

const schemas = { user, pair, shape, tree };

/**
 * Each schema's inferred type.
 */
export interface Types {
    user: v.InferOutput<typeof user>;
    pair: v.InferOutput<typeof pair>;
    shape: v.InferOutput<typeof shape>;
    tree: v.InferOutput<typeof tree>;
}

/**
 * A schema as JSON Schema 2020-12.
 *
 * @param id - which schema
 * @returns its JSON Schema
 */
export const jsonSchema = (id: keyof typeof schemas): unknown =>
    toJsonSchema(schemas[id], { target: 'draft-2020-12' });

/**
 * Every schema as OpenAPI 3.0, converted together so each reference points at its schema in `components.schemas`, as
 * the converter's README shows for OpenAPI
 * (https://github.com/open-circle/valibot/tree/main/packages/to-json-schema#openapi-integration).
 *
 * @returns what goes in `components.schemas`, each schema under its id
 */
export const openApi30 = (): Record<string, unknown> =>
    toJsonSchemaDefs(schemas, {
        target: 'openapi-3.0',
        overrideRef: ({ referenceId }) => `#/components/schemas/${referenceId}`,
    });
