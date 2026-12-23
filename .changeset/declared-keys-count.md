---
"genever": minor
---

A `required` property may be declared by any schema of the same value. Strict mode refused `{ "allOf": [{ "$ref": "#/components/schemas/Base" }, { "type": "object", "required": ["id"] }] }`, the usual way to tighten a base type, as `id` isn't in the member's own `properties`. A `$ref`, a member of `allOf`, `anyOf` or `oneOf`, a pattern of `patternProperties` and an `additionalProperties` schema now count too. A key nothing declares still fails.

A schema without a `type` has that of the `$ref` or `allOf` beside it, so the member above needs no `"type": "object"`.

`{ "additionalProperties": { "type": "string" }, "required": ["a"] }` types `a` as `string` rather than `unknown`, and with `openObjects`, an object of only `dependentRequired` or `dependentSchemas` accepts any other keys.
