---
description: Rendering, definitions, helper types and constructors shared by every schema.
---

# API

## Constructors

Every schema can be created three equivalent ways:

```ts
import { StringSchema, stringSchema } from 'juniper';

new StringSchema({ maxLength: 5 });
StringSchema.create({ maxLength: 5 });
stringSchema({ maxLength: 5 });
```

Every constructor takes a single options object. Every option is optional, and can also be set with the method of the same name, so `stringSchema({ maxLength: 5 })` is the same as `stringSchema().maxLength(5)`.

Some keywords can only be set with a method, because TypeScript can't infer them from the constructor. The constructors' generics are internal and may change without notice. The exception is `CustomSchema`, whose type is its generic parameter.

## Helper types

| Type                  | Example                               | Description                                                                                                                                                                                  |
| --------------------- | ------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `SchemaType`          | `SchemaType<typeof schema>`           | The TypeScript type of a Juniper schema, or of a JSON Schema object.                                                                                                                         |
| `Schema`              | `Schema<number>`                      | A Juniper schema describing a TypeScript type. Accept it as a parameter to take any schema of that type. It can't be passed to `properties` or `arraySchema`: use `NestableSchema` for that. |
| `NestableSchema`      | `NestableSchema<number>`              | A Juniper schema of a TypeScript type that can also be passed to `properties`, `arraySchema` and other builders.                                                                             |
| `JsonSchema`          | `JsonSchema<number>`                  | A rendered JSON Schema object describing a TypeScript type.                                                                                                                                  |
| `OpenApi30JsonSchema` | `OpenApi30JsonSchema<number>`         | What `toJSON({ openApi30: true })` returns. See [OpenAPI](/packages/juniper/guides/openapi#typed-output).                                                                                    |
| `EmptyObject`         | `EmptyObject`                         | An object with no properties. Mostly internal.                                                                                                                                               |
| `PatternProperties`   | ``PatternProperties<`abc${string}`>`` | A string pattern type, for [`patternProperties`](/packages/juniper/reference/schemas#objectschema).                                                                                          |
| `ImportedSchema`      | `ImportedSchema<T>`                   | What [`standardSchema`](#standardschema-source-name-options) and [`importedSchema`](#importedschema-t-document-name) return.                                                                 |
| `KnownFormat`         | `KnownFormat`                         | String formats defined by JSON Schema and OpenAPI 3.0, for [`format`](/packages/juniper/reference/schemas#stringschema).                                                                     |
| `RecursiveSchema`     | `RecursiveSchema<T>`                  | What [`defineRecursive`](#definerecursive-t-name-build) returns, and its `self` argument.                                                                                                    |

`Schema` lets functions accept any schema that describes a type:

```ts
import { numberSchema, stringSchema, type Schema } from 'juniper';

const describe = (schema: Schema<string>) => schema.toJSON();

describe(stringSchema());
// @errors: 2345
describe(numberSchema());
```

`isSchema(value)` tells whether a value is a Juniper schema, and narrows its type:

```ts
import { isSchema } from 'juniper';

const render = (value: unknown) => (isSchema(value) ? value.toJSON() : value);
```

`ComponentsParams`, `StandardSchemaOptions`, `ImportedSchemaParams`, `SerializedSpec`, `SerializedSpecValue`, `JsonSchemaType` and `EmptyIndex` are exported too, for typing the parameters and results of the functions below.

## Errors

Juniper throws a plain `Error` for every mistake it finds at runtime, except for the `RangeError` a [numeric keyword](/packages/juniper/reference/schemas) throws when it is out of range.

## `.toJSON(options?)`

Renders the JSON Schema document. The result should be immediately passed to a validator or serializer. The internal structure is not guaranteed and should not be modified.

The output is deterministic: the same schema always renders the same JSON, and `$defs` (like `components()`) are sorted by name rather than by where they are used. Committed schema or OpenAPI files only change when the schema does.

| Parameter         | Type      | Default                                                   | Description                                                                                                                                                                                                                                                                                |
| ----------------- | --------- | --------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `openApi30`       | `boolean` | `false`                                                   | Output a JSON Schema compliant with OpenAPI 3.0. Keywords 3.0 lacks are rewritten where possible, and dropped otherwise, so the schema may accept more than its 2020-12 form, and never less. The [OpenAPI 3.0 column](/packages/juniper/reference/schemas) lists which keywords are kept. |
| `id`              | `string`  | —                                                         | Value to place in the `$id` field of the document.                                                                                                                                                                                                                                         |
| `schema`          | `boolean` | `false`                                                   | Include the draft as the `$schema` property.                                                                                                                                                                                                                                               |
| `definitionsPath` | `string`  | `'#/$defs/'` (`'#/components/schemas/'` with `openApi30`) | `$ref` prefix for [defined](/packages/juniper/guides/reusing-schemas) schemas. Only `#/$defs/` is embedded in the output; use `components()` for other paths.                                                                                                                              |

**Returns** `JsonSchema<T>`, or `OpenApi30JsonSchema<T>` when `openApi30` is `true` — the rendered JSON Schema document.

To compile the output with Ajv yourself in strict mode, turn off three of its checks, which reject valid JSON Schema that Juniper builds. [Juniper Validator](/packages/juniper-validator/) does this for you:

- `strictTuples: false`, for open tuples: `arraySchema().prefixItem(...)`.
- `allowMatchingProperties: true`, for a property that is in `properties` and also matches a `patternProperties` pattern.
- `strictRequired: false`, for a `required` property that `properties` doesn't name.

## `['~standard']`

Every schema implements [Standard JSON Schema](https://standardschema.dev/), so libraries that accept it can render Juniper schemas themselves.

```ts
import { stringSchema } from 'juniper';

const schema = stringSchema().nullable();

schema['~standard'].jsonSchema.input({ target: 'openapi-3.0' });
// { type: 'string', nullable: true }
```

| Target            | Same as                           |
| ----------------- | --------------------------------- |
| `'draft-2020-12'` | `toJSON()`                        |
| `'openapi-3.0'`   | `toJSON({ openApi30: true })`     |
| `'draft-07'`      | `toJSON()`, rewritten as draft-07 |

`'draft-07'` is the target some tool libraries request, such as the AI SDK and Mastra. Each 2020-12 keyword is rewritten to its draft-07 form: `$defs` become `definitions`, `prefixItems` becomes the array form of `items` (with `additionalItems`), `dependentRequired` and `dependentSchemas` become `dependencies`, and a `$ref` with constraints beside it moves into `allOf`. `unevaluatedProperties` becomes `additionalProperties` when nothing else in the schema evaluates properties. A schema that has no exact draft-07 form, such as one using `maxContains`, throws, so the draft-07 schema accepts the same values as the 2020-12 one.

Other targets throw. `input` and `output` render the same schema, and accept the other `toJSON` options as a second argument.

The schema's type is declared as its Standard `types`, so `StandardJSONSchemaV1.InferInput<typeof schema>` is the same as `SchemaType<typeof schema>`, and a library that accepts a Standard JSON Schema can infer the type of the value it describes. It exists only as a type, never at runtime.

## `.ref(path)`

Returns a schema (which can be modified further) that extends the schema via the [`$ref`](https://json-schema.org/understanding-json-schema/structuring.html#ref) property.

Prefer [`.define(name)`](/packages/juniper/guides/reusing-schemas) for schemas you build with Juniper: it places the definition for you. `.ref(path)` is for schemas stored somewhere Juniper doesn't control.

| Parameter | Type     | Default | Description                                                                                                                                    |
| --------- | -------- | ------- | ---------------------------------------------------------------------------------------------------------------------------------------------- |
| `path`    | `string` | —       | Required. Path to where the schema is actually stored in the document. Final document structure is implementation-specific and not verifiable. |

The referenced schema keeps every constraint it has, since keywords beside a `$ref` can only add to it. Removing one after `ref` (`.ref(path).maxLength(null)`) makes `toJSON()` throw, so remove it first.

To reference a JSON Schema entirely outside of Juniper's control, use `customSchema({ $ref: '...' })`. `ref` is designed for instances where common schemas are pulled into a reusable section, such as [OpenAPI's `components`](https://swagger.io/docs/specification/components/).

```ts
import { stringSchema, objectSchema } from 'juniper';

// string
const idSchema = stringSchema({
    title: 'Custom ID',
    pattern: '^[a-z]{32}$',
});

// { id: string } | null
const resourceSchema = objectSchema({
    properties: {
        id: idSchema.ref('#/components/schemas/id')
    },
    required: ['id'],
});

const nullableResourceSchema = resourceSchema.ref('#/components/schemas/resource').nullable();

console.log({
    components: {
        schemas: {
            id: idSchema.toJSON({ openApi30: true }),
            resource: resourceSchema.toJSON({ openApi30: true }),
            nullableResource: nullableResourceSchema.toJSON({ openApi30: true }),
        },
    },
});
/**
 * {
 *   components: {
 *     schemas: {
 *       id: {
 *          type: 'string',
 *          title: 'Custom ID',
 *          pattern: '^[a-z]{32}$'
 *       },
 *       resource: {
 *          type: 'object',
 *          properties: {
 *            id: { $ref: '#/components/schemas/id' }
 *          },
 *          required: ['id'],
 *       },
 *       nullableResource: {
 *          anyOf: [
 *            { $ref: '#/components/schemas/resource' },
 *            { enum: [null] }
 *          ]
 *       },
 *     }
 *   }
 * }
 */
```

Note: OpenAPI 3.0 ignores keywords beside a `$ref`, and `nullable` only adds `null` to a `type` in the same schema ([3.0.3](https://spec.openapis.org/oas/v3.0.3#schemaNullable)), so a reference that is only made nullable becomes `anyOf` the reference and `null`. Any other change, such as `.maximum()`, is emitted beside the `$ref`, which 3.0 tools may ignore.

## `.define(name)`

Makes the schema a reusable definition, emitted as `$ref` and collected into `$defs`. Any name works: the `$ref` escapes it as a [JSON Pointer](https://www.rfc-editor.org/rfc/rfc6901#section-6) URI fragment, so `.define('a/b c')` is `{ "$ref": "#/$defs/a~1b%20c" }` next to `$defs: { "a/b c": ... }`. See [Reusing schemas with define](/packages/juniper/guides/reusing-schemas).

| Parameter | Type     | Default | Description                                                                 |
| --------- | -------- | ------- | --------------------------------------------------------------------------- |
| `name`    | `string` | —       | Required. Name of the definition, e.g. `User`. Must be unique per document. |

## `defineRecursive<T>(name, build)`

Defines a schema that references itself. See [Recursive schemas](/packages/juniper/guides/reusing-schemas#recursive-schemas).

| Parameter | Type                                      | Default | Description                                                                     |
| --------- | ----------------------------------------- | ------- | ------------------------------------------------------------------------------- |
| `name`    | `string`                                  | —       | Required. Name of the definition.                                               |
| `build`   | `(self: RecursiveSchema<T>) => Schema<T>` | —       | Required. Builds the definition, given a reference to itself. Must produce `T`. |

**Returns** `RecursiveSchema<T>` — a reference to the definition.

## `standardSchema(source, name, options?)`

Imports a schema from a library that implements [Standard JSON Schema](https://standardschema.dev/json-schema). See [Importing schemas](/packages/juniper/guides/importing-schemas).

| Parameter                | Type                      | Default   | Description                                                                              |
| ------------------------ | ------------------------- | --------- | ---------------------------------------------------------------------------------------- |
| `source`                 | `StandardJSONSchemaV1`    | —         | Required. The other library's schema.                                                    |
| `name`                   | `string`                  | —         | Required. Name of the definition, e.g. `User`. Schemas it references are named after it. |
| `options.io`             | `'input' \| 'output'`     | `'input'` | Import what the source accepts, or what it produces (after defaults and transforms).     |
| `options.libraryOptions` | `Record<string, unknown>` | —         | Passed to the source as is, e.g. Zod's `{ reused: 'ref' }`.                              |

**Returns** `ImportedSchema<T>`, where `T` is the source's `StandardJSONSchemaV1.InferInput` (or `InferOutput` with `io: 'output'`). With `io` typed as either side, such as a variable of type `StandardSchemaOptions`, `T` is either type.

The source is asked for `draft-2020-12` when this is called, and for `openapi-3.0` the first time the schema is serialized with `openApi30: true`, since a source may not serve that dialect. Each document is copied as soon as it is returned.

**Throws** when called, if `name` is empty, the source can't produce `draft-2020-12` (such as Zod for `z.date()`) or its document [can't be imported](/packages/juniper/guides/importing-schemas#what-is-rejected): among others, a reference that doesn't resolve, or a `$ref` inside a keyword whose schemas aren't followed, such as an extension keyword. The same holds for `openapi-3.0` when first serialized for OpenAPI 3.0.

## `importedSchema<T>(document, name)`

Imports a draft 2020-12 JSON Schema document, typed as `T`. See [Importing schemas](/packages/juniper/guides/importing-schemas#from-a-json-schema-document).

| Parameter  | Type     | Default | Description                                                                              |
| ---------- | -------- | ------- | ---------------------------------------------------------------------------------------- |
| `document` | `object` | —       | Required. A plain object, copied so later changes to it don't reach the schema.          |
| `name`     | `string` | —       | Required. Name of the definition, e.g. `Node`. Schemas it references are named after it. |

**Returns** `ImportedSchema<T>`. Neither the type nor the document is validated, besides its references.

**Throws** when called, if `name` is empty, the document isn't a plain object (pointing to `standardSchema` when it has `~standard`), or it [can't be imported](/packages/juniper/guides/importing-schemas#what-is-rejected): among others, a reference that doesn't resolve, or a `$ref` inside a keyword whose schemas aren't followed. Only `const`, `default`, `enum`, `example` and `examples` count as data, where a `$ref` key is kept. Also throws from `toJSON({ openApi30: true })`.

## `components(schemas, options?)`

Collects every definition used by `schemas` (including defined schemas themselves), keyed and sorted by name. For documents that keep definitions outside the schema, such as OpenAPI's `components.schemas`.

| Parameter                 | Type       | Default                   | Description                                                                 |
| ------------------------- | ---------- | ------------------------- | --------------------------------------------------------------------------- |
| `schemas`                 | `Schema[]` | —                         | Required. Schemas whose definitions to collect.                             |
| `options.openApi30`       | `boolean`  | `false`                   | Serialize definitions for OpenAPI 3.0.                                      |
| `options.definitionsPath` | `string`   | `'#/components/schemas/'` | `$ref` prefix. Pass the same options to `toJSON` for schemas that use them. |

**Throws** when different schemas are defined with the same name.

## `serializeSpec(spec, options?)`

Serializes every schema in an OpenAPI document, and fills `components.schemas` with the definitions they use, so nothing has to be listed. See [OpenAPI](/packages/juniper/guides/openapi#serializing-a-whole-spec).

| Parameter                 | Type      | Default                   | Description                                                                        |
| ------------------------- | --------- | ------------------------- | ---------------------------------------------------------------------------------- |
| `spec`                    | `object`  | —                         | Required. An OpenAPI document (or any object) with Juniper schemas anywhere in it. |
| `options.openApi30`       | `boolean` | from `spec.openapi`       | Serialize for OpenAPI 3.0. Defaults to `true` when `openapi` is `3.0.x`.           |
| `options.definitionsPath` | `string`  | `'#/components/schemas/'` | `$ref` prefix.                                                                     |

**Returns** a copy of `spec` with every schema replaced by its JSON Schema (typed as `JsonSchema<T>`, or `OpenApi30JsonSchema<T>`), and `components.schemas` holding every definition they use, sorted by name. Other components, and other entries in `components.schemas`, are kept. A defined schema placed in `components.schemas` under its own name becomes its definition, not a reference to itself.

**Throws** when different schemas are defined with the same name, or `components.schemas` already has a different schema under a definition's name.

## `.cast<T>()`

Casts the instance as a schema for a specific TypeScript type. Can only be chained with a `toJSON` call after casting. Useful when declaring a schema for JavaScript-generated objects that are not explicitly enforced in JSON Schema.

```ts
import { objectSchema } from 'juniper';

const kindSym = Symbol.for('kind');

const userSchema = objectSchema({
    properties: {
        id: true,
        email: true,
    },
    additionalProperties: false,
}).cast<{
    [kindSym]: 'user';
    id: string;
    email: string;
}>();
```

## `.metadata(key, value)` / `.metadata(record)`

Attaches custom data to a JSON Schema. Useful for extensions like [`x-` prefixes in OpenAPI](https://swagger.io/specification/#specification-extensions).

| Parameter | Type      | Default | Description                                                            |
| --------- | --------- | ------- | ---------------------------------------------------------------------- |
| `key`     | `string`  | —       | The metadata key. Must not overlap with existing JSON Schema keywords. |
| `value`   | `unknown` | —       | The metadata value.                                                    |

Alternatively, pass a single object `{ key1: val1, key2: val2 }` to set multiple metadata entries at once.

`numberSchema().metadata('maximum', 5)` is forbidden — `maximum` is an existing keyword.

Every JSON Schema 2020-12 keyword is reserved, as are `definitions`, `dependencies`, `additionalItems`, `$recursiveRef` and `$recursiveAnchor` from earlier drafts and OpenAPI's `nullable`, `example` and `discriminator`: as metadata, they would change what the schema accepts, or clash with what Juniper sets. A reserved key fails to compile and throws. `$comment`, which never affects validation, is allowed.
