---
"genever": minor
---

`unevaluatedProperties: false` closes an object as `additionalProperties: false` does, when the keys other keywords evaluate are known from the schema alone, so `{ "type": "object", "unevaluatedProperties": false }` is `Record<string, never>`, where it was ignored. Beside `anyOf`, `oneOf`, `if`, `dependentSchemas` or a schema in `dependencies`, which evaluate keys only for some values, the object stays open.
