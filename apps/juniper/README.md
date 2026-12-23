<div style="text-align:center">

# Juniper

A JSON Schema builder for TypeScript that infers each schema's type and catches schema mistakes at compile time, with JSON Schema 2020-12 and OpenAPI 3.0 output.

[![npm package](https://badge.fury.io/js/juniper.svg)](https://www.npmjs.com/package/juniper)
[![License](https://img.shields.io/npm/l/juniper.svg)](https://github.com/JacobLey/leyman/blob/main/apps/juniper/LICENSE)

</div>

[JSON Schema](https://json-schema.org/) is a vocabulary for describing data formats that is both human and machine readable. Validators accept almost any schema, though, so a mistake like `maxLength` on an array (instead of `maxItems`), or a `required` key that doesn't match one in `properties`, quietly changes what the schema accepts. And since a schema is just JSON, the TypeScript type for the same data has to be written and kept in sync by hand.

Juniper is a JSON Schema generator that focuses on solving two problems:

1. Writing strict and maintainable JSON Schemas.
2. Using those enforced schemas as TypeScript types.

Each schema type (`objectSchema()`, `arraySchema()`, ...) only exposes the keywords that apply to it, so mistakes like the ones above fail to compile. The schemas it emits pass [Ajv's strict mode](https://ajv.js.org/strict-mode.html), with [three of its checks off](#validating-data) that reject valid JSON Schema. `SchemaType<typeof schema>` is the TypeScript type of the data a schema accepts, so the schema is the only place the shape is written down.

Other features:

- The same schema renders as JSON Schema 2020-12 (which OpenAPI 3.1 uses), or as OpenAPI 3.0 with `toJSON({ openApi30: true })`. Keywords 3.0 lacks are rewritten where possible, and dropped otherwise.
- `.define('User')` makes a schema a reusable definition. It is emitted as a `$ref`, and added to `$defs` (or OpenAPI `components`) for you.
- Schemas are immutable, since every method returns a new one. A shared base schema can be narrowed with `pick`, `omit` and `partial`, or combined with `extend`, without changing it.
- The output is deterministic, so a committed spec only changes when a schema does.
- Every schema implements [Standard JSON Schema](https://standardschema.dev/), so tools that accept it can take Juniper schemas directly.

Juniper builds schemas, and doesn't validate data. Pair it with [Ajv](https://ajv.js.org/) or [juniper-validator](https://www.npmjs.com/package/juniper-validator) for that.

Guides and the full reference are on the [docs site](https://jacobley.github.io/leyman/packages/juniper/). For the full motivation, design goals and non-goals, see [WHY-JUNIPER.md](https://github.com/JacobLey/leyman/blob/main/apps/juniper/WHY-JUNIPER.md).

## Contents

- [Install](#install)
- [Example](#example)
- [Usage](#usage)
  - [Type traps](#type-traps)
- [Schemas](#schemas)
- [Reusing schemas with define](#reusing-schemas-with-define)
  - [Recursive schemas](#recursive-schemas)
  - [OpenAPI](#openapi)
- [Deriving object schemas](#deriving-object-schemas)
- [Importing schemas from other libraries](#importing-schemas-from-other-libraries)
- [Validating data](#validating-data)
- [ESLint rules](#eslint-rules)
- [API](#api)
- [Compared to alternatives](#compared-to-alternatives)
- [Also See](#also-see)

## Install

```sh
npm i juniper
```

Requires Node.js 22.13 or later. Juniper is an ESM module, so it _must_ be `import`ed. From CommonJS, use a dynamic import: `const { stringSchema } = await import('juniper');`.

`eslint` is an optional peer dependency, only needed for the [ESLint rules](#eslint-rules). The example below also needs `npm i ajv`.

## Example

<!-- twoslash
declare function getUserInput(): unknown;
-->
```ts
import { Ajv2020 } from 'ajv/dist/2020.js';
import { objectSchema, type SchemaType, stringSchema } from 'juniper';

const schema = objectSchema({
    properties: {
        foo: stringSchema({
            maxLength: 10,
        }).startsWith('abc'),
        bar: stringSchema().nullable(),
        anything: true,
    },
    required: ['foo'],
    additionalProperties: false,
});

/**
 * {
 *    foo: `abc${string}`;
 *    bar?: string | null;
 *    anything?: unknown;
 * }
 */
type ISchema = SchemaType<typeof schema>;

/**
 * {
 *    type: 'object',
 *    properties: {
 *        foo: {
 *            type: 'string',
 *            maxLength: 10,
 *            pattern: '^abc',
 *        },
 *        bar: {
 *            type: ['string', 'null'],
 *        },
 *        anything: true,
 *    },
 *    required: ['foo'],
 *    additionalProperties: false,
 * }
 */
const jsonSchema = schema.toJSON();

const validator = new Ajv2020({ strict: true }).compile<ISchema>(jsonSchema);

const unknownUserInput: unknown = getUserInput();

if (validator(unknownUserInput)) {
    console.log(unknownUserInput.foo); // abc123
}
```

## Usage

Every schema is a class with a function that creates it, so `stringSchema({ maxLength: 10 })`, `StringSchema.create({ maxLength: 10 })` and `new StringSchema({ maxLength: 10 })` are the same. Most options can be set in the constructor, or later with a method of the same name.

Schemas are **immutable**. A method returns a new schema and leaves the one it's called on alone:

```ts
import { numberSchema } from 'juniper';

const integer = numberSchema({ type: 'integer' });
const multipleOfFive = integer.multipleOf(5);

console.log(integer.toJSON()); // { type: 'integer' }
console.log(multipleOfFive.toJSON()); // { type: 'integer', multipleOf: 5 }
```

Mistakes are mostly caught by the types:

<!-- twoslash
// @errors: 2322 2339
-->

```ts
import { arraySchema, booleanSchema, objectSchema, stringSchema } from 'juniper';

// An array has no `maxLength`
arraySchema().maxLength(10);

// `FOO` isn't in `properties`
objectSchema({ properties: { foo: stringSchema() }, required: ['FOO'] });

// An object can't also be a boolean
objectSchema().oneOf([booleanSchema()]);
```

From JavaScript, the same code may run and emit a nonsensical schema. Most of what Juniper is good for needs TypeScript.

### Type traps

TypeScript's errors for these don't say what to change:

- **Enum values need literal types.** `enumSchema({ enum: ['a', 'b'] })` is typed `'a' | 'b'`, but `const values = ['a', 'b']; enumSchema({ enum: values })` is typed `string`. Write the values in place, or declare the variable `as const`.
- **`required` needs literal keys.** `const keys = ['id']; objectSchema({ properties, required: keys })` fails with `Type 'string[]' is not assignable to type 'readonly "id"[]'`. Write `required: ['id']` in place, or declare the variable `as const`.
- **`Schema<T>` cannot be nested.** `Schema<T>` is for accepting a schema and rendering it (`toJSON`, `components`, `serializeSpec`, `anyOf`). Inside `properties`, `arraySchema(...)` or other builders, `const item: Schema<Item> = ...; objectSchema({ properties: { item } })` fails with `Type 'Schema<Item>' is missing the following properties from type 'AbstractSchema<...>'`, and `arraySchema(item)` with `No overload matches this call`. Annotate a schema you'll build on as `NestableSchema<Item>`, or keep its inferred type.
- **`SchemaType` is the validated shape, not your class.** Dates are strings (`stringSchema({ format: 'date-time' })` is `string`), and with `exactOptionalPropertyTypes` an optional property cannot be `undefined`.
- **`EnumSchema` has no `nullable()`** (it is typed `never`, so calling it reports `This expression is not callable`). Put `null` in the enum, or use `mergeSchema().anyOf([enumSchema(...), nullSchema()])`.

## Schemas

Juniper exports the following schema classes with their JSON Schema and TypeScript equivalents:

| Juniper Class    | JSON Schema                           | TypeScript                                 |
| ---------------- | ------------------------------------- | ------------------------------------------ |
| `ArraySchema`    | `type: 'array'`                       | `unknown[]`                                |
| `BooleanSchema`  | `type: 'boolean'`                     | `boolean`                                  |
| `CustomSchema`   | N/A (whatever is provided)            | N/A (whatever is provided)                 |
| `ImportedSchema` | A `$ref` to the imported document     | The source's type, or whatever is provided |
| `EnumSchema`     | `enum: []`                            | Union `\|` of provided literals            |
| `MergeSchema`    | N/A (compositional schema)            | `unknown`, then `\|` or `&` as appropriate |
| `NeverSchema`    | `not: {}`                             | `never`                                    |
| `NullSchema`     | `type: 'null'`                        | `null`                                     |
| `NumberSchema`   | `type: 'number'` OR `type: 'integer'` | `number`                                   |
| `ObjectSchema`   | `type: 'object'`                      | `{}`                                       |
| `StringSchema`   | `type: 'string'`                      | `string`                                   |
| `TupleSchema`    | `type: 'array'`                       | `[unknown]`                                |

There is no `any` schema. Use `mergeSchema()` for `unknown`, or combine unrelated schemas with it (`mergeSchema().anyOf([...])`). `customSchema<T>()` inserts any JSON as it is, for what the others can't express.

The [schema reference](https://jacobley.github.io/leyman/packages/juniper/reference/schemas) has every keyword of each schema: whether the constructor takes it, whether it changes the type, and whether OpenAPI 3.0 has it.

Some behavior to know about:

- Leaving out `additionalProperties` allows any other property, as in JSON Schema, but the TypeScript type only has an index signature when it is set.
- `not(schema)` rejects everything `schema` accepts, including `null` when `schema` is nullable. To make a schema non-nullable again, use `.not(nullSchema())`.
- Each `if` doubles the members of the inferred type, so a dozen on one object take TypeScript about ten seconds. To choose between many shapes, use `oneOf` with a [`discriminator`](https://jacobley.github.io/leyman/packages/juniper/guides/openapi#discriminated-unions).
- A numeric keyword throws a `RangeError` for a value JSON Schema doesn't allow, like a negative `minLength`.

## Reusing schemas with define

`.define(name)` makes a schema a reusable definition. Wherever it is used, it is emitted as a `$ref`, and `toJSON()` adds every definition it references to `$defs`. You reference the schema variable itself, so types flow exactly as they do without `define`, and a reference can never point at a missing definition.

```ts
import { arraySchema, objectSchema, type SchemaType, stringSchema } from 'juniper';

const address = objectSchema({
    properties: { city: stringSchema() },
    required: ['city'],
}).define('Address');

const user = objectSchema({
    properties: { home: address, work: address.nullable() },
}).define('User');

arraySchema(user).toJSON();
/**
 * {
 *   type: 'array',
 *   items: { $ref: '#/$defs/User' },
 *   $defs: {
 *     Address: { type: 'object', properties: { city: { type: 'string' } }, required: ['city'] },
 *     User: {
 *       type: 'object',
 *       properties: {
 *         home: { $ref: '#/$defs/Address' },
 *         work: { anyOf: [{ $ref: '#/$defs/Address' }, { type: 'null' }] },
 *       },
 *     },
 *   },
 * }
 */

// { home?: { city: string }; work?: { city: string } | null }
type User = SchemaType<typeof user>;
```

- Adding annotations (`description`, `title`, ...) or `nullable()` keeps the `$ref`. Any other change, such as `omit()`, makes it a different schema, so it is emitted inline. Define it under its own name to share it too: `user.omit(['home']).define('NewUser')`.
- Two different schemas defined with the same name throw when serialized. OpenAPI 3.0 also refuses a name with anything but letters, digits, `.`, `-` and `_`.
- For a schema stored somewhere Juniper doesn't control, use [`.ref(path)`](https://jacobley.github.io/leyman/packages/juniper/reference/api#ref-path).

See [Reusing schemas](https://jacobley.github.io/leyman/packages/juniper/guides/reusing-schemas).

### Recursive schemas

`defineRecursive` defines a schema that references itself, such as a tree or a comment thread. TypeScript can't infer a recursive type from a builder that uses itself, so declare the type, and the built schema is checked against it.

```ts
import { arraySchema, defineRecursive, numberSchema, objectSchema } from 'juniper';

interface TreeNode {
    value: number;
    children: TreeNode[];
    parent?: TreeNode | null;
}

const tree = defineRecursive<TreeNode>('TreeNode', self =>
    objectSchema({
        properties: {
            value: numberSchema(),
            children: arraySchema(self),
            parent: self.nullable(),
        },
        required: ['value', 'children'],
    })
);
```

See [Recursive schemas](https://jacobley.github.io/leyman/packages/juniper/guides/reusing-schemas#recursive-schemas).

### OpenAPI

OpenAPI 3.1 uses JSON Schema 2020-12, which is what `toJSON()` returns. For OpenAPI 3.0, use `toJSON({ openApi30: true })`. Keywords 3.0 lacks are rewritten where possible, and dropped otherwise, so the 3.0 schema may accept more than the 2020-12 one, and never less.

Write a spec with schemas in place, and `serializeSpec()` serializes them and fills `components.schemas` with every definition they use. The dialect follows `openapi`:

<!-- twoslash
import { numberSchema, objectSchema, stringSchema } from 'juniper';
const user = objectSchema({
    properties: { id: numberSchema(), name: stringSchema() },
    required: ['id', 'name'],
}).define('User');
-->
```ts
import { serializeSpec } from 'juniper';

const spec = serializeSpec({
    openapi: '3.1.0',
    info: { title: 'Blog', version: '1.0.0' },
    paths: {
        '/users/{userId}': {
            get: {
                responses: {
                    200: { description: 'User', content: { 'application/json': { schema: user } } },
                },
            },
        },
    },
});
// spec.components.schemas: { User: { ... } }
```

To build the document another way, `components(schemas, options)` returns the definitions alone. Pass the same options to it and to every `toJSON()`, so that all references point at the same place.

See [OpenAPI](https://jacobley.github.io/leyman/packages/juniper/guides/openapi), which also covers discriminated unions. A complete API, built both ways, is in [e2e/juniper-openapi](https://github.com/JacobLey/leyman/blob/main/e2e/juniper-openapi/test/data/api.ts).

## Deriving object schemas

An API usually needs several shapes of the same resource. `pick`, `omit`, `partial`, `required` and `extend` build them from one schema:

```ts
import { numberSchema, objectSchema, type SchemaType, stringSchema } from 'juniper';

const user = objectSchema({
    properties: {
        id: numberSchema(),
        name: stringSchema(),
        email: stringSchema(),
    },
    required: ['id', 'name'],
    additionalProperties: false,
});

const createUser = user.omit(['id']);
// { name: string; email?: string }
type CreateUser = SchemaType<typeof createUser>;

// { name?: string; email?: string }
const updateUser = createUser.partial();
```

They only change `properties` and `required`, so every other keyword stays, such as `title`. Constraints from combined schemas (`allOf`, `dependentRequired`, ...) still apply too, so a property they require stays required after `partial()`. `extend` is different, and takes some keywords from the schema that is added. See [Deriving object schemas](https://jacobley.github.io/leyman/packages/juniper/guides/deriving-object-schemas).

## Importing schemas from other libraries

A codebase that already describes its data with Zod, TypeBox or JSON Schema files rarely moves to Juniper in one change. Those schemas can be used inside Juniper schemas in the meantime. `standardSchema` takes one from any library that implements [Standard JSON Schema](https://standardschema.dev/json-schema), and infers its type:

```ts
import { arraySchema, objectSchema, type SchemaType, standardSchema, stringSchema } from 'juniper';
import { z } from 'zod';

const Category = z.object({
    name: z.string(),
    get children() {
        return z.array(Category);
    },
});

const product = objectSchema({
    properties: {
        title: stringSchema(),
        categories: arraySchema(standardSchema(Category, 'Category')),
    },
    required: ['title'],
});

type Product = SchemaType<typeof product>;
// { title: string; categories?: { name: string; children: ... }[] }

product.toJSON();
// {
//     type: 'object',
//     properties: {
//         title: { type: 'string' },
//         categories: { type: 'array', items: { $ref: '#/$defs/Category' } },
//     },
//     required: ['title'],
//     $defs: {
//         Category: {
//             type: 'object',
//             properties: {
//                 name: { type: 'string' },
//                 children: { type: 'array', items: { $ref: '#/$defs/Category' } },
//             },
//             required: ['name', 'children'],
//         },
//     },
// }
```

A library writes each `$ref` for its own document, where they'd point at the wrong place once nested. Zod wrote that one as `{ $ref: '#' }`. Juniper gives every referenced schema a definition of its own, and rewrites the references.

`importedSchema<T>(document, name)` does the same for a JSON Schema document, such as a file or a TypeBox schema.

- Only what the library writes into its JSON Schema comes across. Zod leaves out `.refine()`, and any other check JSON Schema can't express, so a validator built from the Juniper schema doesn't run it.
- Nothing checks the `T` of `importedSchema` against its document. The document is taken to be draft 2020-12, so it can't be serialized for OpenAPI 3.0.
- A reference that can't be kept correct, such as one to another document, throws an error that says where it is.

See [Importing schemas](https://jacobley.github.io/leyman/packages/juniper/guides/importing-schemas).

## Validating data

Juniper doesn't validate data. [juniper-validator](https://www.npmjs.com/package/juniper-validator) does, and takes care of everything below. To use [Ajv](https://ajv.js.org/) in strict mode yourself:

- Turn off three of its checks, which reject valid JSON Schema that Juniper can build: `strictTuples: false`, `allowMatchingProperties: true` and `strictRequired: false`. The [reference](https://jacobley.github.io/leyman/packages/juniper/reference/api#tojson-options) says when each one matters.
- Juniper writes the `format` keyword as given, and doesn't check it. Ajv needs [ajv-formats](https://www.npmjs.com/package/ajv-formats) for it. Without that, strict mode fails with `unknown format "email" ignored`.
- A `oneOf` with a `discriminator` needs Ajv's `discriminator: true`.

## ESLint rules

A schema is meant to be built once, at module scope. One built inside a function is built again on every call, and if it has a `define` name, `toJSON()` can throw because two different schemas have that name. The plugin at `juniper/eslint` has a rule that reports those, `juniper/top-level-schema`:

```js
// eslint.config.js
import tsParser from '@typescript-eslint/parser';
import juniper from 'juniper/eslint';

export default [
    {
        files: ['**/*.{js,mjs,cjs,jsx,ts,mts,cts,tsx}'],
        languageOptions: { parser: tsParser },
        ...juniper.configs.recommended,
    },
];
```

ESLint skips `.ts` files, with only a warning, unless the config has both `files` and a parser as above. See [ESLint](https://jacobley.github.io/leyman/packages/juniper/guides/eslint) for what the rule checks, and which TypeScript version the parser needs.

## API

The [API reference](https://jacobley.github.io/leyman/packages/juniper/reference/api) has every function, method, option and type, and the [schema reference](https://jacobley.github.io/leyman/packages/juniper/reference/schemas) every schema.

|                                                                                                                               | What it does                                                                                      |
| ----------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------- |
| [`toJSON(options?)`](https://jacobley.github.io/leyman/packages/juniper/reference/api#tojson-options)                         | Renders a schema. The same schema always renders the same JSON.                                   |
| [`['~standard']`](https://jacobley.github.io/leyman/packages/juniper/reference/api#standard)                                  | Renders it for tools that accept Standard JSON Schema, as draft 2020-12, draft-07 or OpenAPI 3.0. |
| [`define(name)`](https://jacobley.github.io/leyman/packages/juniper/reference/api#define-name)                                | Makes a schema a definition, emitted as a `$ref`.                                                 |
| [`ref(path)`](https://jacobley.github.io/leyman/packages/juniper/reference/api#ref-path)                                      | Emits a `$ref` to a path you manage.                                                              |
| [`metadata(key, value)`](https://jacobley.github.io/leyman/packages/juniper/reference/api#metadata-key-value-metadata-record) | Adds a keyword of your own, such as OpenAPI's `x-` extensions.                                    |
| [`cast<T>()`](https://jacobley.github.io/leyman/packages/juniper/reference/api#cast-t)                                        | Sets a schema's type by hand.                                                                     |
| [`defineRecursive()`](https://jacobley.github.io/leyman/packages/juniper/reference/api#definerecursive-t-name-build)          | Defines a schema that references itself.                                                          |
| [`standardSchema()`](https://jacobley.github.io/leyman/packages/juniper/reference/api#standardschema-source-name-options)     | Imports another library's schema.                                                                 |
| [`importedSchema()`](https://jacobley.github.io/leyman/packages/juniper/reference/api#importedschema-t-document-name)         | Imports a JSON Schema document.                                                                   |
| [`components()`](https://jacobley.github.io/leyman/packages/juniper/reference/api#components-schemas-options)                 | Collects the definitions that schemas use.                                                        |
| [`serializeSpec()`](https://jacobley.github.io/leyman/packages/juniper/reference/api#serializespec-spec-options)              | Serializes a whole OpenAPI document.                                                              |
| [Types](https://jacobley.github.io/leyman/packages/juniper/reference/api#helper-types)                                        | `SchemaType`, `Schema`, `NestableSchema`, `JsonSchema` and others.                                |

To list a TypeScript `enum`'s values for `enumSchema`, use [enum-to-array](https://www.npmjs.com/package/enum-to-array), as in the [recipes](https://jacobley.github.io/leyman/packages/juniper/guides/recipes).

## Compared to alternatives

- [TypeBox](https://www.npmjs.com/package/typebox) — also builds JSON Schema and types together, and ships a validator. But its options accept any keyword, so `maxLength` on an array compiles, and it has no OpenAPI 3.0 output.
- [zod](https://zod.dev/) / [Valibot](https://valibot.dev/) / [joi](https://www.npmjs.com/package/joi) — validation libraries with their own schema formats. Zod and Valibot export JSON Schema, but refinements and transforms don't carry over, so the export isn't the source of truth.
- [json-schema-to-ts](https://www.npmjs.com/package/json-schema-to-ts) / [json-schema-to-typescript](https://www.npmjs.com/package/json-schema-to-typescript) — derive types from a plain JSON Schema, so nothing checks the schema itself.
- [ts-json-schema-generator](https://www.npmjs.com/package/ts-json-schema-generator) — the other direction: generates JSON Schema from TypeScript types as a build step, with constraints like `maxLength` written as unchecked JSDoc tags.

The [comparison page](https://jacobley.github.io/leyman/packages/juniper/comparison) builds the same schemas with Juniper, TypeBox, Zod and Valibot every night. [WHY-JUNIPER.md](https://github.com/JacobLey/leyman/blob/main/apps/juniper/WHY-JUNIPER.md#comparisons) covers what the report doesn't.

## Also See

- [WHY-JUNIPER.md](https://github.com/JacobLey/leyman/blob/main/apps/juniper/WHY-JUNIPER.md) — Motivation, design decisions, and comparison to alternative libraries.
- [juniper-validator](https://www.npmjs.com/package/juniper-validator) — Validation companion for Juniper schemas.
- [genever](https://www.npmjs.com/package/genever) — the reverse: generates TypeScript types from a JSON Schema file, matching the types Juniper infers.
