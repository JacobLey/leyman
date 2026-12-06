---
description: Use Zod, TypeBox and plain JSON Schema documents inside Juniper schemas, with their references rewritten so they survive nesting.
---

# Importing schemas

A codebase that already describes its data with Zod, TypeBox or JSON Schema files rarely moves to Juniper in one change. `standardSchema` and `importedSchema` let those schemas sit inside Juniper schemas in the meantime, so each one is rewritten when it is convenient.

Both return a schema that behaves like one with [`define(name)`](/packages/juniper/guides/reusing-schemas): it is emitted as a `$ref` wherever it is used, and `toJSON()`, `components()` and `serializeSpec()` collect its definitions.

## From a Standard JSON Schema library

`standardSchema` takes a schema from any library that implements [Standard JSON Schema](https://standardschema.dev/json-schema), such as Zod, and infers its type from the library:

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

Juniper asks the library for a draft 2020-12 document when `standardSchema` is called, so the import is the same whenever it is first serialized, and a schema the library can't express (such as Zod's `z.date()`) throws right there. It asks for an OpenAPI 3.0 document the first time the schema is serialized with `openApi30: true`, since a library may not serve that dialect. Each document is copied as soon as the library returns it. Draft-07 is converted from the draft 2020-12 document, as for every Juniper schema.

By default the schema describes what the library accepts. Pass `{ io: 'output' }` for what it produces, which differs once the library applies defaults or transforms. `libraryOptions` is handed to the library untouched, for options such as Zod's `reused: 'ref'`.

::: warning Only JSON Schema comes across
An import holds what the library writes into its JSON Schema, and nothing else. Zod leaves `.refine()`, and any other check JSON Schema can't express, out of its output without saying so. A validator built from the Juniper schema therefore doesn't run those checks.
:::

## From a JSON Schema document

`importedSchema` takes the document itself, for a library without Standard JSON Schema (TypeBox's schemas are their documents) or a schema kept in a file. The type is the generic parameter, and nothing checks it against the document:

```ts
import { importedSchema, type SchemaType } from 'juniper';

interface Node {
    value: number;
    next?: Node;
}

// What TypeBox's `Type.Cyclic({ Node: ... }, 'Node')` is
const document = {
    $defs: {
        Node: {
            $id: 'Node',
            type: 'object',
            required: ['value'],
            properties: { value: { type: 'number' }, next: { $ref: 'Node' } },
        },
    },
    $ref: 'Node',
};

const node = importedSchema<Node>(document, 'Node');

type Imported = SchemaType<typeof node>;
//   ^?

node.toJSON();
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

The document is taken to be draft 2020-12, and a `$schema` saying otherwise is rejected. Because it only exists in that dialect, serializing it with `openApi30: true` throws. Juniper doesn't validate the rest of the document, so a mistake in it shows up when a validator compiles the schema, as with `customSchema`.

The document must be a plain object, as JSON parses to. Anything else throws, and a schema from a Standard JSON Schema library (one with `~standard`) throws pointing to `standardSchema`. The document is copied and its references are checked when `importedSchema` is called, so a document that can't be imported fails there and not later.

## How references are rewritten

A library writes each `$ref` against the root of its own document: `#/$defs/User`, `#` for a schema that contains itself, or TypeBox's `Node`, which is relative to an `$id`. Once the document is a property of another schema, `#` is that other schema, and the rest point at nothing.

Juniper resolves every `$ref` the way a validator does, against the `$id` of the schema around it and then by JSON Pointer or `$anchor`. Each schema that a reference points at becomes a definition of its own, and the references are rewritten to those definitions.

| Where the schema is in the document | Its definition, imported as `Order` |
| ----------------------------------- | ----------------------------------- |
| The root                            | `Order`                             |
| `#/$defs/Address`                   | `Order.Address`                     |
| `#/definitions/Address`             | `Order.Address`                     |
| `#/properties/billing`              | `Order.properties.billing`          |
| `#/$defs/Address/$defs/Zip`         | `Order.$defs.Address.$defs.Zip`     |

`$id`, `$anchor`, `$schema`, `$defs` and `definitions` are left out of the result, since nothing refers to them afterwards. That also keeps two imports apart when both call a schema `Node`, where a validator would refuse the second `$id`.

Zod writes definition names into a `$ref` without percent-encoding them, so the id `50%` becomes `#/$defs/50%`, which is not a valid URI, and the id `a%20b` becomes `#/$defs/a%20b`, which a validator reads as `a b`. Juniper reads each pointer both as written and percent-decoded, and uses whichever finds a schema. When both find one and they differ, as for a document with both ids, the reference is ambiguous and throws. Juniper writes its own references correctly encoded.

Only the subschemas of draft 2020-12 keywords (`contentSchema` included) and `definitions` are followed. Every other keyword is searched, extension keywords included, and a `$ref` (or `$dynamicRef` and the others that can't be kept) inside one throws, since it would otherwise be emitted as written and break once nested. Only `const`, `default`, `enum`, `example` and `examples` count as data: a `$ref` key inside them stays as it is.

## What is rejected

A reference that can't be kept correct throws an error that starts with the import's name and gives the JSON Pointer of the problem, for example `Imported schema "Order": "$ref": "Missing" at "#/properties/a" does not resolve to a schema in the document`. That happens for:

- a `$ref` that doesn't resolve to a schema in the document, such as a reference to another document or a TypeBox `Ref` to nothing
- `$dynamicRef`, `$dynamicAnchor`, `$recursiveRef`, `$recursiveAnchor` and `$vocabulary`, which depend on where a schema is evaluated from
- a `$schema` of another dialect
- an `$id` with a fragment, or the same `$id` or `$anchor` twice
- a `$ref`, or one of the keywords above, inside a keyword whose schemas aren't followed: draft-07's `dependencies`, an extension keyword such as `x-meta`, or a `discriminator`'s `mapping`
- a `$ref` whose pointer finds one schema as written and another percent-decoded
- an `$id`, `$anchor` or `$ref` that isn't a string
- two referenced schemas that would get the same name
- for OpenAPI 3.0, a name with characters other than letters, digits, `.`, `-` and `_`, which `components.schemas` doesn't allow

## Using an import more than once

The same import can be used any number of times, like any definition. Two imports of the same document under one name are also one definition, so importing a schema where it is used works as well as importing it once and sharing the variable.

Different documents under one name throw when serialized, and so does an import that shares a name with a `define`. The names of referenced schemas count too: an import named `Order` with a `$defs/Address` takes `Order.Address`.

Each import keeps its own copy of what it references. Two Zod schemas `A` and `B` that both use one with the id `Address` emit it twice, as `A.Address` and `B.Address`, since Juniper can't tell that the two documents mean the same schema.

## `customSchema` inserts its JSON as it is

[`customSchema`](/packages/juniper/reference/schemas#customschema) doesn't rewrite anything. A `$ref` in it is resolved against the document it ends up in, so `#` is that document's root and `#/$defs/User` is one of Juniper's definitions.

That makes it the right choice for a fragment with no references of its own, or for one that points at a Juniper definition on purpose. A document that references itself needs `importedSchema`.
