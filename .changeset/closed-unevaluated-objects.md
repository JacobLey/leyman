---
"genever": minor
---

`unevaluatedProperties: false` closes an object as `additionalProperties: false` does, when the keys other keywords evaluate are known from the schema alone: those of `properties` and `patternProperties`, in the schema, its `allOf` members and the schemas its `$ref`s refer to. So `{ "properties": { "a": { "type": "string" } }, "unevaluatedProperties": false }` is `{ a?: string }`, where it was ignored. Beside `anyOf`, `oneOf`, `if`, `dependentSchemas` or a schema in `dependencies`, which evaluate keys only for some values, the type stays open.
