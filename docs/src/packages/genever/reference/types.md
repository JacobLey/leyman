---
description: How each JSON Schema keyword becomes a TypeScript type, and what genever keeps that other generators lose.
---

# Type mapping

| JSON Schema                                                                       | TypeScript                                                                                                                                                                                                               |
| --------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `true`, `{}`                                                                      | `unknown`                                                                                                                                                                                                                |
| `false`, `{ "not": {} }`                                                          | `never`                                                                                                                                                                                                                  |
| `type`                                                                            | `string`, `number` (also `integer`), `boolean`, `null`; a `type` array is a union                                                                                                                                        |
| `pattern` of a literal prefix, suffix or substring (`^abc`, `abc$`, `abc`)        | `` `abc${string}` ``, `` `${string}abc` ``, `` `${string}abc${string}` ``                                                                                                                                                |
| any other `pattern`, `format`, lengths, ranges                                    | the plain type, as TypeScript can't express them                                                                                                                                                                         |
| `enum`, `const`                                                                   | literal types, including objects and arrays                                                                                                                                                                              |
| `items`                                                                           | `T[]`                                                                                                                                                                                                                    |
| `items` + `minItems` up to 3                                                      | `[T, ...T[]]`, with `minItems` leading items. Larger values stay `T[]` (see `typedMinItems`)                                                                                                                             |
| `prefixItems` + `items: false`                                                    | `[A, B]`, with items beyond `minItems` optional                                                                                                                                                                          |
| `prefixItems` + `items`                                                           | `[A, B, ...T[]]`. When `maxItems` allows no items beyond the prefix, there is no `...T[]`: `[A?, B?]`, or `[]` without `prefixItems`                                                                                     |
| draft 7 `items` array + `additionalItems`                                         | same as `prefixItems` + `items`                                                                                                                                                                                          |
| `properties` + `required`                                                         | `{ a: A; b?: B }`                                                                                                                                                                                                        |
| `additionalProperties: true` / schema                                             | `[key: string]: unknown` / `T`, or with `properties` or `patternProperties`, a union of `T` and their types: TypeScript applies an index signature to every key, so `T` alone would leave those keys with no valid value |
| `patternProperties`                                                               | an index signature, keyed by `` `x-${string}` `` for a literal prefix like `^x-`, or `string` otherwise, which gives way to the index signatures of other keys or of `propertyNames`, as they allow its values too       |
| `type: "object"` with no properties                                               | `Record<string, unknown>`                                                                                                                                                                                                |
| `dependentRequired`, `dependentSchemas`, draft 7 `dependencies`                   | `{ a?: never } \| { b: B }`                                                                                                                                                                                              |
| `allOf`                                                                           | intersection                                                                                                                                                                                                             |
| `anyOf`, `oneOf`                                                                  | union                                                                                                                                                                                                                    |
| `if` / `then` / `else`                                                            | `(If & Then) \| Else`                                                                                                                                                                                                    |
| `not` of `null` or literal values                                                 | removes them from a union, unless it has a keyword genever only approximates, such as `oneOf`, `$ref` or `pattern` beside a string `const`; `not: {}` is `never`, and any other `not` leaves the type                    |
| `$ref`                                                                            | the referenced named type. It resolves against the nearest `$id`, so `#/$defs/A` inside an embedded resource is that resource's `A`, and may name an `$anchor`                                                           |
| draft-04 `id`, and boolean `exclusiveMinimum`/`exclusiveMaximum`                  | in a schema whose `$schema` is draft-04, or inside one: `id` names a resource as `$id` does, and the booleans make `minimum` and `maximum` exclusive. Elsewhere, `id` is an unknown keyword                              |
| `propertyNames` with a literal prefix or `enum`                                   | the keys of `additionalProperties`: `` `x-${string}` ``, or optional properties `a`, `b`, which also allow the values of each pattern that may match them                                                                |
| `title`, `description`, `deprecated`                                              | JSDoc                                                                                                                                                                                                                    |
| `default`, `examples`, `format`, and constraints such as `minLength` or `maximum` | JSDoc tags, e.g. `@minLength 3`, so editors show them                                                                                                                                                                    |

Subschemas of `allOf`, `anyOf`, `oneOf`, `if`/`then`/`else` and `not` without a `type` of their own apply to their parent's types, as Juniper writes them. So `{ "type": ["string", "null"], "allOf": [{ "pattern": "^a" }] }` is `` `a${string}` | null ``.

Without `additionalProperties`, an object type has no index signature, as Juniper infers: reading an undeclared key is an error, and `keyof` is only the declared keys. Other keys still type-check outside an object literal, but not against a type of only optional properties: TypeScript's weak type check rejects an object sharing none of them, so `{ b: 1 }`, from a variable, isn't a `{ a?: string }`, though the schema accepts it.

The `openObjects` option (`--open-objects`) gives such a type an index signature for the other keys, `[key: string]: unknown`, so every value the schema accepts type-checks: `{ "properties": { "a": { "type": "string" } } }` is `{ a?: string; [key: string]: unknown }`. In exchange, reading a misspelled key is `unknown` rather than an error, `keyof` is `string`, and `Omit` drops every declared property. A `patternProperties` index signature keyed by any string gives way to it. In either mode, `additionalProperties: false` gives a type of only the declared properties, as does an `additionalProperties` no value is valid for, such as `{ "not": {} }`.

An object of only its declared properties, by `additionalProperties: false` or a `const` or `enum` object, also closes an intersection it is in: the other members of an `allOf`, and the branches of an `anyOf` beside it, lose each index signature it has none of. So `{ "allOf": [{ "properties": { "a": { "type": "string" } }, "additionalProperties": true }, { "properties": { "a": { "type": "string" }, "b": { "type": "number" } }, "additionalProperties": false }] }` is `{ a?: string; b?: number }`. A `$ref` is a named type of its own and keeps its index signature, so beside one the type still allows other keys.

`unevaluatedProperties: false` (or `{ "not": {} }`, which JSON Schema defines to behave the same) closes an object as `additionalProperties: false` does when the keys other keywords evaluate are known from the schema alone: those of `properties`, in the schema, its `allOf` members and the schemas its `$ref`s refer to, at any depth, and of the schema's own `patternProperties`. Their properties stay in the type, so `{ "allOf": [{ "properties": { "a": { "type": "string" } } }], "unevaluatedProperties": false }` is `{ a?: string }`. It leaves the type open, as without it, beside a keyword that evaluates keys only for some values (`anyOf`, `oneOf`, `if`, `dependentSchemas` or a schema in `dependencies`), one that evaluates every key (`additionalProperties` or `unevaluatedProperties` of a member), or a member's `patternProperties`, whose index signature the closed object would drop.

A property named after a member of `Object.prototype`, such as `toString` or `constructor`, keeps the type its schema gives it, though TypeScript checks every object's inherited member against it. So `{}`, which `{ "properties": { "toString": { "type": "string" } } }` accepts, isn't assignable to `{ toString?: string }`: tsc reports "Type '() => string' is not assignable to type 'string'". genever doesn't widen the type to allow the inherited member, as that would also allow a function where the schema allows a string.

## Not supported

- `$dynamicRef` and `$recursiveRef` throw `GeneverUnsupportedError`. `genever()` only reads one document, so with it, a `$ref` to another file does too. The CLI and `geneverFile` load referenced files and URLs: see [References to other files](/packages/genever/guides/references). References may use `$id` and `$anchor`.
- `unevaluatedItems` and `contains` are accepted, but don't change the type, nor does `unevaluatedProperties` other than `false` or `{ "not": {} }`.
- `discriminator` is accepted in plain JSON Schema too, since [Juniper](/packages/juniper/guides/openapi#discriminated-unions) and Ajv use it there, and doesn't change the type: the branches narrow on the property as a union does. [Strict mode](/packages/genever/guides/strict-mode) checks it can tell the branches apart.
- Swagger 2.0 documents.
- An OpenAPI document's `webhooks` and operations' `callbacks` have no types, though their schemas in `components` do.


## Precise types

Where other generators commonly lose type information, genever keeps it:

| Schema                                                                | genever                              | Often generated instead                                      |
| --------------------------------------------------------------------- | ------------------------------------ | ------------------------------------------------------------ |
| `prefixItems: [{ number }, { number }]`, `items: false`               | `[number, number]`                   | `never[]`, `any[]`, or `[number, number, ...number[]]`       |
| `oneOf` of objects with a `kind` const                                | a union that narrows on `kind`       | one object, with each branch's properties optional, or `any` |
| `pattern: "^usr_"`                                                    | `` `usr_${string}` ``                | `string`                                                     |
| `patternProperties: { "^x-": string }`, `additionalProperties: false` | ``{ [key: `x-${string}`]: string }`` | `{ [k: string]: unknown }`, or `string` for every key        |
| recursive `$defs`                                                     | recursive named types                | `any` after a few levels, or `undefined`                     |
| `enum: ["a", 42, null]`                                               | `"a" \| 42 \| null`                  | `string \| number \| null`                                   |

Each row is checked by the probes on the [comparison](/packages/genever/comparison) page, which runs genever and other tools on the same documents every night.

## Stability of generated files

The text of a generated file is not part of genever's API. Formatting, ordering, and how a type is written (e.g. `Record<string, number>` or `{ [key: string]: number }`) may change in any release.

The types TypeScript reads from it are. A change that makes a generated type accept or reject different values, or read differently (such as a union becoming an intersection), is a breaking change.
