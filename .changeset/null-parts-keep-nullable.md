---
"juniper": patch
---

A nullable schema stays nullable when the parts of its `allOf`, `anyOf`, `oneOf`, `not` or `if` accept `null` without being typed: `nullSchema()`, an `enumSchema()` with `null`, a `mergeSchema()`, or a `customSchema()` (which Juniper can't see into, so it keeps `null`). `objectSchema().nullable().anyOf([foo, nullSchema()])` was emitted with `type: "object"`, so it rejected `null` although its type allows it, and strict Ajv rejected the `null` branch. `nullSchema()` no longer repeats `null` in its `type` when made nullable.
