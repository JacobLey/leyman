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

Each schema type (`objectSchema()`, `arraySchema()`, ...) only exposes the keywords that apply to it, so mistakes like the ones above fail to compile. The schemas it emits pass [Ajv's strict mode](https://ajv.js.org/strict-mode.html), with [three of its checks off](#tojsonoptions) that reject valid JSON Schema. `SchemaType<typeof schema>` is the TypeScript type of the data a schema accepts, so the schema is the only place the shape is written down.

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
- [Schemas](#schemas)
- [Reusing schemas with define](#reusing-schemas-with-define)
- [Importing schemas from other libraries](#importing-schemas-from-other-libraries)
- [API](#api)
- [Recipes](#recipes)
- [ESLint rules](#eslint-rules)
- [Compared to alternatives](#compared-to-alternatives)
- [Also See](#also-see)

## Install

```sh
npm i juniper
```

Requires Node.js 22.13 or later. `eslint` is an optional peer dependency, only needed for the [ESLint rules](#eslint-rules). The Example below also needs `npm i ajv`.

Juniper writes the `format` keyword as given, and does not check it. If a schema uses `format`, use a validator that supports the formats you need. juniper-validator does, and Ajv needs [ajv-formats](https://www.npmjs.com/package/ajv-formats) (with `strict: true`, compiling a schema with `format: 'email'` throws `unknown format "email" ignored` without it).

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

Juniper is an ESM module. That means it _must_ be `import`ed. To load from a CJS module, use dynamic import `const { stringSchema } = await import('juniper');`.

For every schema exported, there is both a class and functional constructor. The class can be instantiated directly via the `new` keyword, or via the static `create` method. The functional constructor is a reference to the `create` method. All three are equivalent:

```ts
import { StringSchema, stringSchema } from 'juniper';

// All methods are logically the same
const schema1 = new StringSchema({ maxLength: 10 });
const schema2 = StringSchema.create({ maxLength: 10 });
const schema3 = stringSchema({ maxLength: 10 })

console.log(schema3 instanceof StringSchema); // true
```

Juniper instances are **immutable**. Calling an instance method does not alter the existing instance. Every method that "alters" the schema returns a clone:

```ts
import { numberSchema } from 'juniper';

const schema1 = numberSchema({ type: 'integer' });
const schema2 = schema1.multipleOf(5);

console.log(schema1 === schema2); // false
console.log(schema1.toJSON()); // { type: 'integer' }
console.log(schema2.toJSON()); // { type: 'integer', multipleOf: 5 }
```

Juniper is designed to be used with TypeScript. It can be used from JavaScript, but much of its value, including type inference and the compile-time checks on schemas, needs TypeScript. Many schema restrictions are enforced only by the types:

<!-- twoslash
// @errors: 2322 2345 2349
-->
```ts
import { booleanSchema, objectSchema } from 'juniper';

const bool = booleanSchema().anyOf([
    booleanSchema({ description: 'provides no extra benefit' })
]);

const obj = objectSchema({
    properties: {
        foo: 123,
    },
    // FOO does not exist in properties
    required: ['FOO'],
}).properties({
    // already assigned above
    foo: booleanSchema(),
}).oneOf([
    // An object cannot also be a boolean
    bool
]);
```

The above code fails TypeScript validation. It does not necessarily fail at runtime, and the resulting JSON Schema may be nonsensical.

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

Notes:

- `NumberSchema` can emit type `integer` or `number` (default) based on the `type` field. This does not impact TypeScript typings.
- `MergeSchema` without merging anything is a generic `unknown`. Methods like `allOf` and `anyOf` can produce unions such as `number | string`.
- `TupleSchema` is a convenience wrapper around `ArraySchema` that enforces strict tuples. The same result can be achieved with `ArraySchema` directly.
- `CustomSchema` is for breaking out of the Juniper environment. Its use is discouraged but may be the best option when integrating with existing JSON Schemas or for gradual adoption.
- `ImportedSchema` holds a schema from another library, or a whole JSON Schema document. See [Importing schemas from other libraries](#importing-schemas-from-other-libraries).
- There is no `any` schema. Use `MergeSchema` for `unknown`. If `any` is truly required, use `CustomSchema` (default output is an always-valid empty schema).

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

- A schema derived from a definition keeps the `$ref` when it only adds annotations (`description`, `title`, `examples`, ...) or is made `nullable()`. Any other change, such as `omit()` or an extra constraint, makes it a different schema, so it is emitted inline. Define it under its own name to share it too: `user.omit(['id']).define('NewUser')`.
- Definition names are unique. Two different schemas defined with the same name throw when serialized. The same schema can be used any number of times. For OpenAPI 3.0, a name may only hold letters, digits, `.`, `-` and `_`, and any other throws.
- `.ref(path)` is still there for schemas Juniper doesn't own, where the path is up to you.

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

tree.toJSON();
/**
 * {
 *   $ref: '#/$defs/TreeNode',
 *   $defs: {
 *     TreeNode: {
 *       type: 'object',
 *       properties: {
 *         value: { type: 'number' },
 *         children: { type: 'array', items: { $ref: '#/$defs/TreeNode' } },
 *         parent: { anyOf: [{ $ref: '#/$defs/TreeNode' }, { type: 'null' }] },
 *       },
 *       required: ['value', 'children'],
 *     },
 *   },
 * }
 */
```

`self`, and the returned schema, are references to the definition: they support `nullable()` and annotations such as `description()`, and are used like any other defined schema. Definitions can also reference each other by nesting `defineRecursive` calls.

### OpenAPI

OpenAPI keeps shared schemas in `components.schemas`. `components()` collects every definition reachable from the given schemas, ready to place there. With `openApi30: true`, references already point at `#/components/schemas/`. For OpenAPI 3.1 (JSON Schema 2020-12), pass `definitionsPath`.

<!-- twoslash
import { numberSchema, objectSchema, stringSchema } from 'juniper';
const user = objectSchema({
    properties: { id: numberSchema(), name: stringSchema() },
    required: ['id', 'name'],
}).define('User');
const newUser = user.omit(['id']).define('NewUser');
const post = objectSchema({
    properties: { title: stringSchema(), author: user },
    required: ['title', 'author'],
}).define('Post');
-->
```ts
import { components } from 'juniper';

// OpenAPI 3.0: { openApi30: true }
const options = { definitionsPath: '#/components/schemas/' };

const spec = {
    openapi: '3.1.0',
    components: { schemas: components([user, newUser, post], options) },
    paths: {
        '/users/{userId}': {
            get: {
                responses: {
                    200: {
                        description: 'User',
                        content: { 'application/json': { schema: user.toJSON(options) } },
                    },
                },
            },
        },
    },
};
```

Or write the spec with schemas in place, and let `serializeSpec()` serialize them and fill `components.schemas`. The dialect follows `openapi`, and no schema has to be listed, so no `$ref` can dangle:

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

A complete users and posts API, built both ways, with [openapi3-ts](https://www.npmjs.com/package/openapi3-ts) and with `serializeSpec()`, and checked to be valid OpenAPI 3.0 and 3.1, is in [e2e/juniper-openapi](https://github.com/JacobLey/leyman/blob/main/e2e/juniper-openapi/test/data/api.ts).

## Importing schemas from other libraries

A codebase that already describes its data with Zod, TypeBox or plain JSON Schema documents rarely moves to Juniper in one change. Those schemas can be used inside Juniper schemas in the meantime, so each one is rewritten when it is convenient.

The difficulty is references. A library writes each `$ref` against the root of its own document (`#/$defs/User`, or `#` for a schema that contains itself), so they point at the wrong place once the document is a property of another schema. `standardSchema` and `importedSchema` turn every schema the document references into a definition of its own, named after the import, and rewrite the references to those definitions.

`standardSchema` takes a schema from any library that implements [Standard JSON Schema](https://standardschema.dev/json-schema), such as Zod, and infers its type:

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

Zod wrote that reference as `{ $ref: '#' }`. Left as it was, it would have pointed at the product.

`importedSchema` takes a JSON Schema document, for a library without Standard JSON Schema or a schema kept in a file. Its type is given as the generic parameter:

```ts
import { importedSchema } from 'juniper';
import { type Static, Type } from 'typebox';

const Node = Type.Cyclic(
    { Node: Type.Object({ value: Type.Number(), next: Type.Optional(Type.Ref('Node')) }) },
    'Node'
);

importedSchema<Static<typeof Node>>(Node, 'Node').toJSON();
// {
//     $ref: '#/$defs/Node',
//     $defs: {
//         Node: { $ref: '#/$defs/Node.Node' },
//         'Node.Node': {
//             type: 'object',
//             required: ['value'],
//             properties: { value: { type: 'number' }, next: { $ref: '#/$defs/Node.Node' } },
//         },
//     },
// }
```

An import behaves like a schema with [`define(name)`](#reusing-schemas-with-define): it is emitted as a `$ref` wherever it is used, its definitions are collected by `toJSON()`, `components()` and `serializeSpec()`, and the same import can be used any number of times. Some things differ from a schema built with Juniper:

- Only what the library writes into its JSON Schema comes across. Zod leaves `.refine()`, and any other check JSON Schema can't express, out of its output, so a validator built from the Juniper schema doesn't run it.
- A schema the document references is named after the import: `Category.User` for one in `$defs` (or `definitions`), and the import's name followed by the path for one anywhere else, such as `Category.properties.owner`. `$id`, `$anchor`, `$schema`, `$defs` and `definitions` are removed, since nothing refers to them afterwards.
- The same document imported twice under one name is one definition. Different documents under one name throw when serialized, and so does an import that shares a name with a `define`. Two imports that use the same schema each keep a copy: Zod schemas `A` and `B` that both use one with the id `Address` emit `A.Address` and `B.Address`.
- A reference that Juniper can't keep correct throws an error saying where it is. That covers a reference to another document, one that doesn't resolve, `$dynamicRef`, a `$schema` of another dialect, and a `$ref` inside a keyword whose schemas aren't followed, such as an extension keyword.
- `standardSchema` asks the library for draft 2020-12 when it is called, and for OpenAPI 3.0 the first time the schema is serialized with `openApi30: true`. A document given to `importedSchema` is taken to be draft 2020-12, so it can't be serialized for OpenAPI 3.0.

[`customSchema`](#customschema) doesn't do any of this. It inserts its JSON as it is, which is what you want for a fragment with no references of its own.

## API

Juniper throws a plain `Error` for every mistake it finds at runtime, apart from the `RangeError` for a numeric keyword out of range (see [Generic Schema Methods](#generic-schema-methods)).

### Helper Types

| Type                  | Interface                                  | Description                                                                                                                                                                                                                                           |
| --------------------- | ------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `SchemaType`          | `SchemaType<Schema>` \| `SchemaType<JSON>` | Extracts the TypeScript type from a Juniper class or JSON Schema object.                                                                                                                                                                              |
| `Schema`              | `Schema<number>`                           | A Juniper Schema instance describing a TypeScript type. Accept it as a parameter to render it, or to pass to `components`, `serializeSpec`, `anyOf` and the like. It can't be passed to `properties` or `arraySchema`; see [Type traps](#type-traps). |
| `NestableSchema`      | `NestableSchema<number>`                   | A Juniper schema of a TypeScript type that can also be passed to `properties`, `arraySchema` and other builders.                                                                                                                                      |
| `JsonSchema`          | `JsonSchema<number>`                       | A JSON Schema object describing the specified TypeScript type.                                                                                                                                                                                        |
| `OpenApi30JsonSchema` | `OpenApi30JsonSchema<number>`              | What `toJSON({ openApi30: true })` returns: no `true`/`false` sub-schemas, and a single `type`, so it can be assigned to OpenAPI libraries' 3.0 schema types (e.g. openapi3-ts's `oas30.SchemaObject`) without a cast.                                |
| `EmptyObject`         | `EmptyObject`                              | Describes an actually-empty object. Mostly internal but exposed for convenience.                                                                                                                                                                      |
| `PatternProperties`   | ``PatternProperties<`abc${string}`>``      | Describes a string pattern type. See [`ObjectSchema.patternProperties`](#objectschema).                                                                                                                                                               |
| `KnownFormat`         | `KnownFormat`                              | String formats defined by JSON Schema and OpenAPI 3.0. See [`StringSchema.format`](#stringschema).                                                                                                                                                    |
| `RecursiveSchema`     | `RecursiveSchema<T>`                       | What [`defineRecursive`](#definerecursivetname-build) returns, and its `self` argument.                                                                                                                                                               |
| `ImportedSchema`      | `ImportedSchema<T>`                        | What [`standardSchema`](#standardschemasource-name-options) and [`importedSchema`](#importedschematdocument-name) return.                                                                                                                             |

`isSchema(value)` is a type guard for whether `value` is a Juniper schema (`value is Schema<T>`). `ComponentsParams`, `StandardSchemaOptions`, `ImportedSchemaParams`, `SerializedSpec`, `SerializedSpecValue`, `JsonSchemaType` and `EmptyIndex` are also exported, for typing the parameters and results of the functions above.

### Constructors

Every schema can be created three ways:

- `new` keyword — `new StringSchema({ maxLength: 5 })`
- static `create` method — `StringSchema.create({ maxLength: 5 })`
- functional constructor — `stringSchema({ maxLength: 5 })`

All three are equivalent. Every constructor takes a single options object. Every parameter is optional and can also be set via a method of the same name:

<!-- twoslash
import { StringSchema, stringSchema } from 'juniper';
-->
```ts
// All the same schema
stringSchema({ maxLength: 5 });
StringSchema.create().maxLength(5);
new StringSchema({}).maxLength(5);
```

Not every property can be set in the constructor. Some must be set with a method, because of limits on what TypeScript can infer. Schema constructors make heavy use of TypeScript generics. These generics are internal and may change without announcement. The exception is `CustomSchema`, whose type is provided via the generic parameter.

Every method returns a clone of the original instance (immutable).

### Generic Schema Helper Methods

The following methods are available on every schema instance for rendering and typing.

---

#### `.toJSON(options?)`

Renders the JSON Schema document. The result should be immediately passed to a validator or serializer. The internal structure is not guaranteed and should not be modified.

The output is deterministic: the same schema always renders the same JSON, and `$defs` (like `components()`) are sorted by name rather than by where they are used. Committed schema or OpenAPI files only change when the schema does.

**Parameters**

| Parameter         | Type      | Default                                                   | Description                                                                                                                                                                                                                                                                    |
| ----------------- | --------- | --------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `openApi30`       | `boolean` | `false`                                                   | Output a JSON Schema compliant with OpenAPI 3.0. Keywords 3.0 lacks are rewritten where possible, and dropped otherwise, so the schema may accept more than its 2020-12 form, and never less. The OpenAPI 3.0 column of each [schema](#schemas) lists which keywords are kept. |
| `id`              | `string`  | —                                                         | Value to place in the `$id` field of the document.                                                                                                                                                                                                                             |
| `schema`          | `boolean` | `false`                                                   | Include the draft as the `$schema` property.                                                                                                                                                                                                                                   |
| `definitionsPath` | `string`  | `'#/$defs/'` (`'#/components/schemas/'` with `openApi30`) | `$ref` prefix for [defined](#reusing-schemas-with-define) schemas. Only `#/$defs/` is embedded in the output; use `components()` for other paths.                                                                                                                              |

**Returns** `JsonSchema<T>`, or `OpenApi30JsonSchema<T>` when `openApi30` is `true` — the rendered JSON Schema document.

In OpenAPI 3.0, a schema that loses a keyword accepts more, so whatever negates it would accept less. A `not` of such a schema is left out too, as is the `then` of an `if` on one, and a `oneOf` whose branches could then overlap becomes an `anyOf`.

To compile the output with Ajv yourself in strict mode, turn off three of its checks, which reject valid JSON Schema that Juniper builds. [Juniper Validator](https://www.npmjs.com/package/juniper-validator) does this for you:

- `strictTuples: false`, for open tuples: `arraySchema().prefixItem(...)`.
- `allowMatchingProperties: true`, for a property that is in `properties` and also matches a `patternProperties` pattern.
- `strictRequired: false`, for a `required` property that `properties` doesn't name.

---

#### `['~standard']`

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

---

#### `.ref(path)`

Returns a schema (which can be modified further) that extends the schema via the [`$ref`](https://json-schema.org/understanding-json-schema/structuring.html#ref) property.

Prefer [`.define(name)`](#reusing-schemas-with-define) for schemas you build with Juniper: it places the definition for you. `.ref(path)` is for schemas stored somewhere Juniper doesn't control.

**Parameters**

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

---

#### `.define(name)`

Makes the schema a reusable definition, emitted as `$ref` and collected into `$defs`. Any name works: the `$ref` escapes it as a [JSON Pointer](https://www.rfc-editor.org/rfc/rfc6901#section-6) URI fragment, so `.define('a/b c')` is `{ "$ref": "#/$defs/a~1b%20c" }` next to `$defs: { "a/b c": ... }`. See [Reusing schemas with define](#reusing-schemas-with-define).

| Parameter | Type     | Default | Description                                                                 |
| --------- | -------- | ------- | --------------------------------------------------------------------------- |
| `name`    | `string` | —       | Required. Name of the definition, e.g. `User`. Must be unique per document. |

---

#### `defineRecursive<T>(name, build)`

Defines a schema that references itself. See [Recursive schemas](#recursive-schemas).

| Parameter | Type                                      | Default | Description                                                                     |
| --------- | ----------------------------------------- | ------- | ------------------------------------------------------------------------------- |
| `name`    | `string`                                  | —       | Required. Name of the definition.                                               |
| `build`   | `(self: RecursiveSchema<T>) => Schema<T>` | —       | Required. Builds the definition, given a reference to itself. Must produce `T`. |

**Returns** `RecursiveSchema<T>` — a reference to the definition.

---

#### `standardSchema(source, name, options?)`

Imports a schema from a library that implements [Standard JSON Schema](https://standardschema.dev/json-schema). See [Importing schemas from other libraries](#importing-schemas-from-other-libraries).

| Parameter                | Type                      | Default   | Description                                                                              |
| ------------------------ | ------------------------- | --------- | ---------------------------------------------------------------------------------------- |
| `source`                 | `StandardJSONSchemaV1`    | —         | Required. The other library's schema.                                                    |
| `name`                   | `string`                  | —         | Required. Name of the definition, e.g. `User`. Schemas it references are named after it. |
| `options.io`             | `'input' \| 'output'`     | `'input'` | Import what the source accepts, or what it produces (after defaults and transforms).     |
| `options.libraryOptions` | `Record<string, unknown>` | —         | Passed to the source as is, e.g. Zod's `{ reused: 'ref' }`.                              |

**Returns** `ImportedSchema<T>`, where `T` is the source's `StandardJSONSchemaV1.InferInput` (or `InferOutput` with `io: 'output'`).

With `io` typed as either side (such as a variable of type `StandardSchemaOptions`), `T` is either type.

The source is asked for `draft-2020-12` when `standardSchema` is called, so the result doesn't depend on when it is first serialized. It is asked for `openapi-3.0` the first time the schema is serialized with `openApi30: true`, since a source may not serve that dialect. Each document is copied as soon as the source returns it. Draft-07 (through [`['~standard']`](#standard)) is converted from the draft 2020-12 document, as for every schema.

**Throws** when called, if the source can't produce `draft-2020-12` (such as Zod for `z.date()`), or its document can't be imported (see [`importedSchema`](#importedschematdocument-name)), or `name` is empty. When first serialized for OpenAPI 3.0, it throws the same for the `openapi-3.0` document, and when a definition would get a name with characters other than letters, digits, `.`, `-` and `_`, which `components.schemas` doesn't allow.

---

#### `importedSchema<T>(document, name)`

Imports a draft 2020-12 JSON Schema document. See [Importing schemas from other libraries](#importing-schemas-from-other-libraries).

| Parameter  | Type     | Default | Description                                                                              |
| ---------- | -------- | ------- | ---------------------------------------------------------------------------------------- |
| `document` | `object` | —       | Required. A plain object, copied so later changes to it don't reach the schema.          |
| `name`     | `string` | —       | Required. Name of the definition, e.g. `Node`. Schemas it references are named after it. |

**Returns** `ImportedSchema<T>`. Neither the type nor the document is validated, besides its references. A document without `$schema` is taken to be draft 2020-12.

Every `$ref` is resolved the way a validator would: against the `$id` of the schema around it, then by JSON Pointer or `$anchor`. A pointer is read both as written and percent-decoded, and must find one schema, because Zod writes definition names into `$ref` unencoded (`#/$defs/50%`, or `#/$defs/a%20b` for the id `a%20b`).

Only the subschemas of draft 2020-12 keywords (`contentSchema` included) and `definitions` are followed. Every other keyword is searched, extension keywords included, and a reference inside one throws rather than being left to break. Only `const`, `default`, `enum`, `example` and `examples` count as data, so a `$ref` key inside them is kept as it is.

**Throws** when called if `document` isn't a plain object (pointing to `standardSchema` when it has `~standard`) or `name` is empty, and, naming the JSON Pointer of the problem, for:

- a `$ref` that doesn't resolve to a schema in the document, such as a reference to another document or a TypeBox `Ref` to nothing
- `$dynamicRef`, `$dynamicAnchor`, `$recursiveRef`, `$recursiveAnchor` or `$vocabulary`, which depend on where a schema is evaluated from
- a `$schema` other than draft 2020-12's
- an `$id` with a fragment, or the same `$id` or `$anchor` twice
- a `$ref`, or one of the keywords above, inside a keyword whose schemas aren't followed: draft-07's `dependencies`, an extension keyword such as `x-meta`, or a `discriminator`'s `mapping`
- a `$ref` whose pointer finds one schema as written and another percent-decoded
- an `$id`, `$anchor` or `$ref` that isn't a string
- two referenced schemas that would get the same name

`toJSON({ openApi30: true })` throws as well, since the document only exists as draft 2020-12. Use `standardSchema` with a source that serves `openapi-3.0` for that.

---

#### `components(schemas, options?)`

Collects every definition used by `schemas` (including defined schemas themselves), keyed and sorted by name. For documents that keep definitions outside the schema, such as OpenAPI's `components.schemas`.

| Parameter                 | Type       | Default                   | Description                                                                 |
| ------------------------- | ---------- | ------------------------- | --------------------------------------------------------------------------- |
| `schemas`                 | `Schema[]` | —                         | Required. Schemas whose definitions to collect.                             |
| `options.openApi30`       | `boolean`  | `false`                   | Serialize definitions for OpenAPI 3.0.                                      |
| `options.definitionsPath` | `string`   | `'#/components/schemas/'` | `$ref` prefix. Pass the same options to `toJSON` for schemas that use them. |

**Throws** when different schemas are defined with the same name.

---

#### `serializeSpec(spec, options?)`

Serializes every schema in an OpenAPI document, and fills `components.schemas` with the definitions they use, so nothing has to be listed (see [OpenAPI](#openapi)).

| Parameter                 | Type      | Default                   | Description                                                                        |
| ------------------------- | --------- | ------------------------- | ---------------------------------------------------------------------------------- |
| `spec`                    | `object`  | —                         | Required. An OpenAPI document (or any object) with Juniper schemas anywhere in it. |
| `options.openApi30`       | `boolean` | from `spec.openapi`       | Serialize for OpenAPI 3.0. Defaults to `true` when `openapi` is `3.0.x`.           |
| `options.definitionsPath` | `string`  | `'#/components/schemas/'` | `$ref` prefix.                                                                     |

**Returns** a copy of `spec` with every schema replaced by its JSON Schema (typed as `JsonSchema<T>`, or `OpenApi30JsonSchema<T>`), and `components.schemas` holding every definition they use, sorted by name. Other components, and other entries in `components.schemas`, are kept. A defined schema placed in `components.schemas` under its own name becomes its definition, not a reference to itself.

**Throws** when different schemas are defined with the same name, or `components.schemas` already has a different schema under a definition's name.

---

#### `.cast<T>()`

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

---

#### `.metadata(key, value)` / `.metadata(record)`

Attaches custom data to a JSON Schema. Useful for extensions like [`x-` prefixes in OpenAPI](https://swagger.io/specification/#specification-extensions).

**Parameters**

| Parameter | Type      | Default | Description                                                            |
| --------- | --------- | ------- | ---------------------------------------------------------------------- |
| `key`     | `string`  | —       | The metadata key. Must not overlap with existing JSON Schema keywords. |
| `value`   | `unknown` | —       | The metadata value.                                                    |

Alternatively, pass a single object `{ key1: val1, key2: val2 }` to set multiple metadata entries at once.

`numberSchema().metadata('maximum', 5)` is forbidden, because `maximum` is an existing keyword.

Every JSON Schema 2020-12 keyword is reserved, as are `definitions`, `dependencies`, `additionalItems`, `$recursiveRef` and `$recursiveAnchor` from earlier drafts and OpenAPI's `nullable`, `example` and `discriminator`: as metadata, they would change what the schema accepts, or clash with what Juniper sets. A reserved key fails to compile and throws. `$comment`, which never affects validation, is allowed.

---

### Generic Schema Methods

The following methods are available on every schema. All methods return a new (cloned) instance.

| Method                                                                                                       | Constructor Parameter | Can be Unset | Changes Types |
| ------------------------------------------------------------------------------------------------------------ | :-------------------: | :----------: | :-----------: |
| [`title`](https://json-schema.org/draft/2020-12/json-schema-validation.html#rfc.section.9.1)                 |          ✅           |      ✅      |      ❌       |
| [`description`](https://json-schema.org/draft/2020-12/json-schema-validation.html#rfc.section.9.1)           |          ✅           |      ✅      |      ❌       |
| [`default`](https://json-schema.org/draft/2020-12/json-schema-validation.html#rfc.section.9.2)               |          ✅           |      ✅      |      ❌       |
| [`deprecated`](https://json-schema.org/draft/2020-12/json-schema-validation.html#rfc.section.9.3)            |          ✅           |      ✅      |      ❌       |
| [`example(s)`](https://json-schema.org/draft/2020-12/json-schema-validation.html#rfc.section.9.5)            |          ❌           |      ❌      |      ❌       |
| [`readOnly`](https://json-schema.org/draft/2020-12/json-schema-validation.html#rfc.section.9.4)              |          ✅           |      ✅      |      ❌       |
| [`writeOnly`](https://json-schema.org/draft/2020-12/json-schema-validation.html#rfc.section.9.4)             |          ✅           |      ✅      |      ❌       |
| [`allOf`](https://json-schema.org/understanding-json-schema/reference/combining.html#allof)                  |          ❌           |      ❌      |      ✅       |
| [`anyOf`](https://json-schema.org/understanding-json-schema/reference/combining.html#anyof)                  |          ❌           |      ❌      |      ✅       |
| [`oneOf`](https://json-schema.org/understanding-json-schema/reference/combining.html#oneof)                  |          ❌           |      ❌      |      ✅       |
| [`not`](https://json-schema.org/understanding-json-schema/reference/combining.html#not)                      |          ❌           |      ❌      |      ✅       |
| [`if then else`](https://json-schema.org/understanding-json-schema/reference/conditionals.html#if-then-else) |          ❌           |      ❌      |      ✅       |
| [`nullable`](https://swagger.io/docs/specification/data-models/data-types/#null)                             |          ❌           |      ❌      |      ✅       |

Individual schemas may not expose every method when the result would be nonsensical or forbidden (e.g. `EnumSchema` cannot be `nullable`).

A numeric keyword takes only the values JSON Schema allows, as a method or a constructor parameter, and throws a `RangeError` naming the keyword for any other: `multipleOf` takes a finite number above 0, `minimum`, `maximum` and their exclusive forms a finite number, and the counts (`minLength`, `maxItems`, `minContains`, `maxProperties` and the rest) a non-negative integer. A maximum of `Infinity`, or a minimum of `-Infinity`, sets no limit, so unsets the keyword.

`not(schema)` rejects everything `schema` accepts, including `null` when `schema` is nullable. To make a nullable schema non-nullable, pass `nullSchema()`:

```ts
import { nullSchema, stringSchema } from 'juniper';

// string, emitted as { type: 'string' }
const name = stringSchema().nullable().not(nullSchema());
```

By contrast, `.not(stringSchema().nullable())` rejects every string as well as `null`, so nothing passes.

Each `if` doubles the members of the inferred type, as a value either matches its condition or doesn't. For objects, TypeScript checks 8 of them on one schema in about a second, but takes about ten seconds for 12. To choose between many shapes, use `oneOf` with a `discriminator` instead: its union grows by one member per shape.

---

### `ArraySchema`

Represents `type: 'array'`. TypeScript type: `unknown[]`.

| Method                                                                                                           | Constructor Parameter | Can be Unset | Changes Types | OpenAPI 3.0 |
| ---------------------------------------------------------------------------------------------------------------- | :-------------------: | :----------: | :-----------: | :---------: |
| [`items`](https://json-schema.org/understanding-json-schema/reference/array.html#items)                          |          ✅           |      ❌      |      ✅       |     ✅      |
| [`maxItems`](https://json-schema.org/draft/2020-12/json-schema-validation.html#rfc.section.6.4.1)                |          ✅           |      ✅      |      ❌       |     ✅      |
| [`minItems`](https://json-schema.org/draft/2020-12/json-schema-validation.html#rfc.section.6.4.2)                |          ✅           |      ✅      |      ✅       |     ✅      |
| [`uniqueItems`](https://json-schema.org/draft/2020-12/json-schema-validation.html#rfc.section.6.4.3)             |          ✅           |      ✅      |      ❌       |     ✅      |
| [`contains`](https://json-schema.org/understanding-json-schema/reference/array.html#contains)                    |          ❌           |      ❌      |      ✅       |     ❌      |
| [`maxContains`](https://json-schema.org/draft/2020-12/json-schema-validation.html#rfc.section.6.4.4)             |          ✅           |      ✅      |      ❌       |     ❌      |
| [`minContains`](https://json-schema.org/draft/2020-12/json-schema-validation.html#rfc.section.6.4.5)             |          ✅           |      ✅      |      ❌       |     ❌      |
| [`(prepend)prefixItem`](https://json-schema.org/understanding-json-schema/reference/array.html#tuple-validation) |          ❌           |      ❌      |      ✅       |     ❌      |

`minItems` up to 3 makes those items required in the type, so an empty array is rejected where the schema rejects it:

```ts
import { arraySchema, stringSchema, type SchemaType } from 'juniper';

const tags = arraySchema(stringSchema()).minItems(1);
// [string, ...string[]]
type Tags = SchemaType<typeof tags>;
```

Prefix items are optional in the type beyond `minItems`, since `prefixItems` alone doesn't require any item to exist:

```ts
import { arraySchema, numberSchema, stringSchema, type SchemaType } from 'juniper';

const open = arraySchema(stringSchema()).prefixItem(numberSchema());
// [number?, ...string[]]
type Open = SchemaType<typeof open>;

const required = open.minItems(1);
// [number, ...string[]]
type Required = SchemaType<typeof required>;
```

`tupleSchema()` sets `minItems` itself, so all of its items are required.

Larger values, or a `number` variable, leave the type as an array. To build a value from an array of unknown length, narrow it first, as a length check alone does not:

```ts
const isNonEmpty = <T>(array: T[]): array is [T, ...T[]] => array.length > 0;
```

---

### `EnumSchema`

Represents `enum: []`. TypeScript type: union of provided literals.

| Method                                                                                           | Constructor Parameter | Can be Unset | Changes Types | OpenAPI 3.0 |
| ------------------------------------------------------------------------------------------------ | :-------------------: | :----------: | :-----------: | :---------: |
| [`enum(s)`](https://json-schema.org/draft/2020-12/json-schema-validation.html#rfc.section.6.1.2) |          ✅           |      ❌      |      ✅       |     ✅      |

---

### `NumberSchema`

Represents `type: 'number'` or `type: 'integer'`. TypeScript type: `number`.

| Method                                                                                                    | Constructor Parameter | Can be Unset | Changes Types | OpenAPI 3.0 |
| --------------------------------------------------------------------------------------------------------- | :-------------------: | :----------: | :-----------: | :---------: |
| [`type`](https://json-schema.org/draft/2020-12/json-schema-validation.html#rfc.section.6.1.1)             |          ✅           |      ✅      |      ❌       |     ✅      |
| [`multipleOf`](https://json-schema.org/draft/2020-12/json-schema-validation.html#rfc.section.6.2.1)       |          ✅           |      ❌      |      ❌       |     ✅      |
| [`maximum`](https://json-schema.org/draft/2020-12/json-schema-validation.html#rfc.section.6.2.2)          |          ✅           |      ✅      |      ❌       |     ✅      |
| [`exclusiveMaximum`](https://json-schema.org/draft/2020-12/json-schema-validation.html#rfc.section.6.2.3) |          ✅           |      ✅      |      ❌       |     ✅      |
| [`minimum`](https://json-schema.org/draft/2020-12/json-schema-validation.html#rfc.section.6.2.4)          |          ✅           |      ✅      |      ❌       |     ✅      |
| [`exclusiveMinimum`](https://json-schema.org/draft/2020-12/json-schema-validation.html#rfc.section.6.2.5) |          ✅           |      ✅      |      ❌       |     ✅      |

---

### `ObjectSchema`

Represents `type: 'object'`. TypeScript type: `{}`.

| Method                                                                                                                    | Constructor Parameter | Can be Unset | Changes Types | OpenAPI 3.0 |
| ------------------------------------------------------------------------------------------------------------------------- | :-------------------: | :----------: | :-----------: | :---------: |
| [`properties`](https://json-schema.org/understanding-json-schema/reference/object.html#properties)                        |          ✅           |      ✅      |      ✅       |     ✅      |
| [`maxProperties`](https://json-schema.org/draft/2020-12/json-schema-validation.html#rfc.section.6.5.1)                    |          ✅           |      ✅      |      ❌       |     ✅      |
| [`minProperties`](https://json-schema.org/draft/2020-12/json-schema-validation.html#rfc.section.6.5.2)                    |          ✅           |      ✅      |      ❌       |     ✅      |
| [`required`](https://json-schema.org/draft/2020-12/json-schema-validation.html#rfc.section.6.5.3)                         |          ✅           |      ✅      |      ✅       |     ✅      |
| [`additionalProperties`](https://json-schema.org/understanding-json-schema/reference/object.html#additional-properties)   |          ✅           |      ✅      |      ✅       |     ✅      |
| [`patternProperties`](https://json-schema.org/understanding-json-schema/reference/object.html#pattern-properties)         |          ❌           |      ✅      |      ✅       |     ❌      |
| [`propertyNames`](https://json-schema.org/understanding-json-schema/reference/object.html#propertyNames)                  |          ✅           |      ❌      |      ❌       |     ❌      |
| [`dependentRequired`](https://json-schema.org/understanding-json-schema/reference/conditionals.html#dependentrequired)    |          ❌           |      ❌      |      ✅       |     ✅      |
| [`dependentSchemas`](https://json-schema.org/understanding-json-schema/reference/conditionals.html#dependentschemas)      |          ❌           |      ❌      |      ✅       |     ✅      |
| [`unevaluatedProperties`](https://json-schema.org/understanding-json-schema/reference/object.html#unevaluated-properties) |          ✅           |      ❌      |      ❌       |     ❌      |

**`additionalProperties` beside other keys:** TypeScript applies an index signature to every key, where the schema only applies `additionalProperties` to keys nothing else covers. So the index signature also allows the types of `properties` and `patternProperties`: `{ properties: { a: stringSchema() }, additionalProperties: numberSchema() }` is `{ a?: string; [key: string]: number | string }`. Declared keys keep their own type when read.

**Note on `additionalProperties`:** JSON Schema interprets omitting `additionalProperties` as `additionalProperties: true`. The emitted TypeScript type includes the index signature only when `additionalProperties` is explicitly set to `true`:

```ts
import { objectSchema, type SchemaType } from 'juniper';

const empty = objectSchema();
// EmptyObject — no index signature
type EmptyObject = SchemaType<typeof empty>;

const indexed = empty.additionalProperties(true);
// Record<string, unknown>
type IndexedObject = SchemaType<typeof indexed>;
```

**In OpenAPI 3.0**, which has no `patternProperties`, a set `additionalProperties` also allows the pattern schemas' values, for any key, so nothing the pattern covers is rejected: `additionalProperties: false` becomes the pattern's schema, and a schema becomes an `anyOf` with it. An unset or `true` `additionalProperties` stays as it is.

**Note on `propertyNames`:** Every name must match its schema, including those in `properties`. It doesn't change the type. To type the names too, use `patternProperties`. OpenAPI 3.0 has no `propertyNames`, so it is left out there.

**Note on `patternProperties`:** The key is a regular expression pattern and cannot be interpreted directly as a TypeScript string type. Wrap the key with the `PatternProperties` helper type:

```ts
import { numberSchema, objectSchema, type PatternProperties, type SchemaType } from 'juniper';

const startsOrEndsWith = objectSchema()
    .patternProperties(
        '^abc' as PatternProperties<`abc${string}`>,
        true
    )
    .patternProperties(
        'xyz$' as PatternProperties<`${string}xyz`>,
        numberSchema()
    );

// Record<`abc${string}`, unknown> & Record<`${string}xyz`, number>
type Output = SchemaType<typeof startsOrEndsWith>;
```

**Deriving schemas with `pick`, `omit` and `partial`:** Build variants of an object schema, such as the create, update and response shapes of the same resource. They only change `properties` and `required`. Every other keyword (`additionalProperties`, `title`, ...) is kept, so reset any that no longer fit.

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

// { id: number; name?: string }, only `name` is optional
const summary = user.pick(['id', 'name']).partial(['name']);
```

Keys are checked against the schema's properties, so a typo is a compile error. Constraints added by combining schemas (`allOf`, `if`, `dependentRequired`, ...) still apply to the result, in both the JSON Schema and its type. For example, a property required through `dependentRequired` stays required after `partial()`.

`required()` with no keys marks every property as required, the inverse of `partial()`:

<!-- twoslash
import { numberSchema, objectSchema, stringSchema } from 'juniper';
const user = objectSchema({
    properties: {
        id: numberSchema(),
        name: stringSchema(),
        email: stringSchema(),
    },
    required: ['id', 'name'],
    additionalProperties: false,
});
-->
```ts
// { id: number; name: string; email: string }
const fullUser = user.required();
```

**Combining schemas with `extend`:** Add the properties of another object schema, such as fields shared by many resources. Duplicate properties are a compile error, and `required` is combined.

<!-- twoslash
import { numberSchema, objectSchema, stringSchema } from 'juniper';
const user = objectSchema({
    properties: {
        id: numberSchema(),
        name: stringSchema(),
        email: stringSchema(),
    },
    required: ['id', 'name'],
    additionalProperties: false,
});
-->
```ts
const timestamps = objectSchema({
    properties: { createdAt: stringSchema(), updatedAt: stringSchema() },
    required: ['createdAt'],
});

// { id: number; name: string; email?: string; createdAt: string; updatedAt?: string }
const storedUser = user.extend(timestamps);
```

Unlike `allOf`, `additionalProperties` applies to the combined properties, so `storedUser` is still closed over all five. When the added schema sets `additionalProperties`, `unevaluatedProperties`, `propertyNames`, `minProperties` or `maxProperties`, its value replaces the original's, in both the JSON Schema and its type. `patternProperties`, `dependentRequired`, `dependentSchemas` and combined schemas (`allOf`, `if`, ...) of both apply. Annotations (`title`, ...), `nullable()` and `define()` come from the schema `extend` is called on.

**Discriminated unions:** Pass `discriminator` to `oneOf` to name the property that tells the branches apart. Every branch must require it, as a string enum of one value that no other branch uses, or it's a compile error. The output gets OpenAPI's `discriminator` keyword:

<!-- twoslash
import { booleanSchema, enumSchema, numberSchema, objectSchema } from 'juniper';
-->
```ts
const cat = objectSchema({
    properties: { kind: enumSchema({ enum: ['cat'] }), lives: numberSchema() },
    required: ['kind'],
});
const dog = objectSchema({
    properties: { kind: enumSchema({ enum: ['dog'] }), goodBoy: booleanSchema() },
    required: ['kind'],
});

// { kind: 'cat'; lives?: number } | { kind: 'dog'; goodBoy?: boolean }
const pet = objectSchema().oneOf([cat, dog], { discriminator: 'kind' });

pet.toJSON();
// { type: 'object', oneOf: [...], discriminator: { propertyName: 'kind' } }
```

`discriminator` is emitted in every output, so Ajv needs its `discriminator: true` option, which also makes it check only the branch the property selects. [`juniper-validator`](https://www.npmjs.com/package/juniper-validator) turns it on.

---

### `StringSchema`

Represents `type: 'string'`. TypeScript type: `string`.

| Method                                                                                                                | Constructor Parameter | Can be Unset | Changes Types | OpenAPI 3.0 |
| --------------------------------------------------------------------------------------------------------------------- | :-------------------: | :----------: | :-----------: | :---------: |
| [`format`](https://json-schema.org/draft/2020-12/json-schema-validation.html#rfc.section.7)                           |          ✅           |      ✅      |      ❌       |     ✅      |
| [`maxLength`](https://json-schema.org/draft/2020-12/json-schema-validation.html#rfc.section.6.3.1)                    |          ✅           |      ✅      |      ❌       |     ✅      |
| [`minLength`](https://json-schema.org/draft/2020-12/json-schema-validation.html#rfc.section.6.3.1)                    |          ✅           |      ✅      |      ❌       |     ✅      |
| [`pattern`](https://json-schema.org/draft/2020-12/json-schema-validation.html#rfc.section.6.3.3)                      |          ✅           |      ❌      |      ❌       |     ✅      |
| `startsWith`                                                                                                          |          ❌           |      ❌      |      ✅       |     ✅      |
| `endsWith`                                                                                                            |          ❌           |      ❌      |      ✅       |     ✅      |
| `contains`                                                                                                            |          ❌           |      ❌      |      ✅       |     ✅      |
| [`contentEncoding`](https://json-schema.org/understanding-json-schema/reference/non_json_data.html#contentencoding)   |          ✅           |      ✅      |      ❌       |     ❌      |
| [`contentMediaType`](https://json-schema.org/understanding-json-schema/reference/non_json_data.html#contentmediatype) |          ✅           |      ✅      |      ❌       |     ❌      |

OpenAPI 3.0 has no `contentEncoding` or `contentMediaType`, so they are left out of its output. Use `format('byte')` (base64) or `format('binary')` instead.

`startsWith`, `endsWith`, and `contains` are wrappers around the `pattern` property with special TypeScript handling to narrow the inferred string type (e.g. `startsWith('abc')` produces `` `abc${string}` ``).

`format` autocompletes the formats defined by JSON Schema and OpenAPI 3.0 (`date-time`, `email`, `uuid`, `uri`, ..., exported as the `KnownFormat` type), and accepts any other string as a custom format.

---

### `TupleSchema`

Represents `type: 'array'` with strict tuple semantics. TypeScript type: `[unknown]`. A convenience wrapper around `ArraySchema` that prevents editing `items` directly. Every `TupleSchema` is an `ArraySchema`.

Items are added in order with `prefixItem` (or in front with `prependPrefixItem`). The constructor has no item option, and `minItems`, `maxItems` and `items` are set for you (the length is fixed, with no extra items):

```ts
import { numberSchema, stringSchema, tupleSchema, type SchemaType } from 'juniper';

const pair = tupleSchema().prefixItem(stringSchema()).prefixItem(numberSchema());
// [string, number]
type Pair = SchemaType<typeof pair>;

pair.toJSON();
// { type: 'array', minItems: 2, maxItems: 2, items: false, prefixItems: [{ type: 'string' }, { type: 'number' }] }
```

| Method                                                                                                           | Constructor Parameter | Can be Unset | Changes Types | OpenAPI 3.0 |
| ---------------------------------------------------------------------------------------------------------------- | :-------------------: | :----------: | :-----------: | :---------: |
| [`uniqueItems`](https://json-schema.org/draft/2020-12/json-schema-validation.html#rfc.section.6.4.3)             |          ✅           |      ✅      |      ❌       |     ✅      |
| [`contains`](https://json-schema.org/understanding-json-schema/reference/array.html#contains)                    |          ❌           |      ❌      |      ✅       |     ❌      |
| [`maxContains`](https://json-schema.org/draft/2020-12/json-schema-validation.html#rfc.section.6.4.4)             |          ✅           |      ✅      |      ❌       |     ❌      |
| [`minContains`](https://json-schema.org/draft/2020-12/json-schema-validation.html#rfc.section.6.4.5)             |          ✅           |      ✅      |      ❌       |     ❌      |
| [`(prepend)prefixItem`](https://json-schema.org/understanding-json-schema/reference/array.html#tuple-validation) |          ❌           |      ❌      |      ✅       |     ❌      |

---

### `BooleanSchema`

Represents `type: 'boolean'`. TypeScript type: `boolean`.

Exposes all [generic schema methods](#generic-schema-methods). Does not expose `not` (use `EnumSchema` to restrict boolean values).

---

### `NullSchema`

Represents `type: 'null'`. TypeScript type: `null`.

OpenAPI 3.0 has no `null` type, so there it is `{ enum: [null] }`, as a schema with no `type` allows `null`. A nullable reference becomes `anyOf` the reference and that schema, since `nullable` only adds `null` to a `type` in the same schema.

Exposes all [generic schema methods](#generic-schema-methods).

---

### `NeverSchema`

Represents `not: {}`. TypeScript type: `never`.

Exposes all [generic schema methods](#generic-schema-methods).

---

### `MergeSchema`

A compositional schema with no inherent type constraint. TypeScript type: `unknown` initially, narrowed to `|` or `&` via `anyOf`/`allOf`. Use this for generic `unknown` types or to combine unrelated schemas.

Exposes all [generic schema methods](#generic-schema-methods).

---

### `CustomSchema`

Accepts arbitrary JSON Schema content. TypeScript type is provided via the generic parameter.

```ts
import { customSchema } from 'juniper';

const mySchema = customSchema<{ foo: string }>({
    type: 'object',
    properties: { foo: { type: 'string' } },
    required: ['foo'],
});
```

Use `CustomSchema` when integrating with pre-existing JSON Schemas or adopting Juniper incrementally. Its use is discouraged in greenfield code.

The JSON is inserted as it is, wherever the schema is used, so a `$ref` in it is resolved against the document it ends up in: `#` is that document's root, and `#/$defs/User` is one of Juniper's definitions. That is useful for pointing at a definition on purpose, but a document that references itself breaks when nested. Use [`standardSchema` or `importedSchema`](#importing-schemas-from-other-libraries) for those.

Its methods besides `toJSON`, `cast` and `['~standard']` are typed `never`. Calling one anyway (through a cast) throws, rather than returning a schema that has lost the JSON.

---

### `ImportedSchema`

A schema from another library, or a JSON Schema document, made with [`standardSchema`](#standardschemasource-name-options) or [`importedSchema`](#importedschematdocument-name). It is always emitted as a `$ref` to its definition. Like `CustomSchema`, it has no methods besides `toJSON`, `cast` and `['~standard']`.

`ImportedSchema.create({ name, document })` is what both functions are built on: `document(target)` returns the document for `'draft-2020-12'` or `'openapi-3.0'`. It is called for `'draft-2020-12'` when the schema is created, and for `'openapi-3.0'` the first time the schema is serialized with `openApi30: true`, and each document is copied as soon as it is returned. Use it for a source that has documents in both dialects but doesn't implement Standard JSON Schema.

Calling a method it doesn't have anyway (through a cast) throws, as it does for `CustomSchema`.

## Recipes

### TypeScript Enum

TypeScript `enums` are object dictionaries that sometimes have [reverse mappings](https://www.typescriptlang.org/docs/handbook/enums.html#reverse-mappings), so you cannot trivially get all values via `Object.values`. The [enum-to-array](https://www.npmjs.com/package/enum-to-array) package resolves this:

```ts
import { enumToValues } from 'enum-to-array';
import { enumSchema } from 'juniper';

enum MyEnum {
    FOO = 'BAR',
    ABC = 123,
}

enumSchema({
    enum: enumToValues(MyEnum)
}).toJSON();
// { enum: ['BAR', 123] }
```

## ESLint rules

The plugin is a separate entry point, so importing `juniper` never loads it, and `eslint` is only needed when you use it:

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

`configs.recommended` registers the plugin (namespace `juniper`) and turns on every rule below as an error. It names no files, so the config it's spread into says which to lint.

ESLint only lints `.js`, `.mjs` and `.cjs` files unless a config's `files` says otherwise, and reads TypeScript only with a parser such as [typescript-eslint](https://typescript-eslint.io/)'s (`npm i --save-dev @typescript-eslint/parser`). Without both, it skips `.ts` files with nothing but a warning. That parser loads the TypeScript compiler API, which TypeScript 7.0 doesn't ship, so it needs TypeScript 6 installed as `typescript`.

### `juniper/top-level-schema`

Reports a schema built inside a function, or in a class instance field, rather than once at module scope. Every builder call clones the schema, so a schema built per call is wasted work at best. At worst, `toJSON()` throws because two different instances are defined under the same `.define()` name.

```ts
import { objectSchema, stringSchema } from 'juniper';

// ❌ built on every request
const badHandler = (body: unknown) => objectSchema({ properties: { name: stringSchema() } });

// ✅ built once
const bodySchema = objectSchema({ properties: { name: stringSchema() } });
const goodHandler = (body: unknown) => bodySchema;
```

It checks calls to the schema factories (`objectSchema()`, `ObjectSchema.create()`, `defineRecursive()`, ...) imported from `juniper`. Schemas built in a `defineRecursive` callback, or in a function called immediately at module scope, are fine, since those run once. Methods called on an existing schema (`.toJSON()`, `.pick()`, ...) aren't checked.

A helper that builds a schema from its arguments, called only at module scope, is reported too. Disable the rule for that helper with a comment saying so.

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
