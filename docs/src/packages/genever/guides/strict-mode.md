---
description: The mistakes genever rejects in strict mode, and how types follow validators without it.
---

# Strict mode

A schema can be valid JSON Schema and still be a mistake. Validators ignore these, so the schema silently accepts more, or less, than it appears to. Strict mode (the default) fails on them with a `GeneverStrictModeError`, rather than generating a type that hides the problem. It lists every mistake, each with a JSON Pointer to the schema at fault, so one run shows all there is to fix:

```
"maxLength" only applies to type "string", not "number" (at #/properties/age/maxLength)
and 1 more:
- Unknown keyword "minLenght" (at #/properties/name/minLenght)
```

## Keywords that do nothing

- An unknown keyword, such as a misspelled `maxLenght`. Keywords starting with `x-` are allowed, as are OpenAPI's keywords in an OpenAPI document or with `openApi30`. Allow others your tools add, such as VS Code's `markdownDescription`, with `--allow-keyword markdownDescription`, once for each, or `allowKeywords: ['markdownDescription']`.
- A keyword JSON Schema added in 2019-09 or 2020-12, such as `unevaluatedProperties` or `prefixItems`, in a schema whose `$schema` is draft-07 or earlier, or in OpenAPI 3.0, which don't have it.
- A keyword beside a `$ref` in a schema whose `$schema` is draft-07 or earlier, or in OpenAPI 3.0, where the `$ref` replaces the whole schema, such as `maxLength` or `nullable`: `Keyword "maxLength" beside "$ref" is ignored in draft-07`. Annotations (`title`, `description`, `default`, `examples`, `deprecated`, `readOnly`, `writeOnly`, and OpenAPI's `example`, `externalDocs` and `xml`), keywords starting with `x-`, and those that name the schema or hold others (`$schema`, `$id`, `id`, `$anchor`, `$comment`, `definitions` and `$defs`) are allowed, as ignoring them changes nothing.
- A type specific keyword in a schema without a `type`, or whose `type` it doesn't apply to, such as `maxLength` on a number. `format` applies to strings and numbers, as OpenAPI's `int64` and `double` do. Subschemas of `allOf`, `anyOf`, `oneOf`, `if`/`then`/`else` and `not` inherit their parent's type, and a schema without one has that of the `$ref` or `allOf` beside it.
- A `required` property that no schema of the same value declares. It may be declared by the schema itself (in `properties`, by a pattern of `patternProperties`, or by an `additionalProperties` schema, whose type it then has), a parent, a `$ref`, or a member of `allOf`, `anyOf` or `oneOf`. So `{ "allOf": [{ "$ref": "#/$defs/User" }, { "required": ["id"] }] }` passes if `User` has an `id`, and makes it required.
- `then` or `else` without `if`.
- OpenAPI 3.0's `nullable: true` beside an `enum` (or `const`) without `null`, which lists every value, so `null` isn't one ([OpenAPI's clarification](https://github.com/OAI/OpenAPI-Specification/blob/3.0.3/proposals/003_Clarify-Nullable.md)). Add `null` to the `enum`. Without strict mode, the type is only the `enum`'s values.
- A `discriminator` whose property isn't required, by the schema or by every `oneOf`/`anyOf` branch, or whose `mapping` names a schema that doesn't exist. Its values aren't checked, as OpenAPI may take them from component names.

## Schemas that accept nothing, or less than they declare

- `minLength` greater than `maxLength`, and the same for `minItems`/`maxItems`, `minProperties`/`maxProperties` and `minContains`/`maxContains`.
- `minimum`/`exclusiveMinimum` and `maximum`/`exclusiveMaximum` that no number fits between, or no integer for `type: "integer"`.
- An `enum` or `const` value that isn't of the schema's `type`.
- A `required` property whose schema is never valid (such as `false`), or more required properties than `maxProperties` allows.
- `minProperties` more than the properties of an object that allows no others, by `additionalProperties: false` or `{ "not": {} }`, or by `unevaluatedProperties` of either when the schema has no `allOf` or `$ref`, whose keys it would also allow.
- A tuple (`prefixItems` with `items: false`) shorter than `minItems`, or longer than `maxItems`.
- A property one part of a schema requires that another part closed by `additionalProperties`, or a `const` or `enum` object, doesn't allow, as `additionalProperties` only reads the `properties` beside it. So `{ "allOf": [{ "properties": { "a": {} }, "additionalProperties": false }, { "properties": { "b": {} }, "required": ["b"] }] }` fails with `Required property "b" is never valid, as another part of the schema doesn't allow it`. Without strict mode, the type is `never`.
- A property that a dependent (`dependentRequired`, `dependentSchemas` or `dependencies`) gives a key the object doesn't allow, by `additionalProperties`, or `unevaluatedProperties` without `allOf` or `$ref`. So of `{ "properties": { "a": { "type": "string" } }, "additionalProperties": false, "dependentRequired": { "a": ["b"] } }`, `a` can never be present. Without strict mode, it is `?: never`.
- A `$ref` back to a schema it is part of, without a property or item in between, such as `{ "anyOf": [{ "$ref": "#" }, { "type": "string" }] }`. It applies to the same value again, so a validator never finishes checking it, and JSON Schema leaves its behavior undefined.

Every schema Juniper builds passes.

## Without strict mode

If only a keyword is in the way, `--allow-keyword` keeps the other checks. For schemas you don't control, disable strict mode with `--no-strict` (or `strict: false`). The type then follows what a validator accepts, and is never narrower, apart from an OpenAPI `discriminator`'s [`mapping`](/packages/genever/guides/openapi):

- Unknown keywords, and keywords that don't apply to the type, are ignored, as validators ignore them.
- A schema without a `type` accepts every type. `{ "properties": { "a": … } }` is the object, or any string, number, boolean, `null` or array.
- A type whose constraints contradict each other is `never`. For `{ "type": ["string", "null"], "minLength": 3, "maxLength": 2 }`, only `null` is valid.
- Tuple items beyond `maxItems` are left out.
- A `$ref` back to a schema it is part of, without a property or item in between, is `never`: it can't be why a value is valid. The `anyOf` above is `string`. A schema it passes through on the way back is inlined, as TypeScript rejects a type that refers to itself outside an object or array.

Some features are unsupported in either mode, as ignoring them would loosen the type: `$dynamicRef` and `$recursiveRef` throw a `GeneverUnsupportedError`.
