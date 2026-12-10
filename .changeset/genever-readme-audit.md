---
"genever": patch
---

Document in the README that an optional `requestBody` needs `NonNullable` to look into, that a non-numeric response status (`default`, `2XX`) keeps `status === 200` from narrowing `OperationResult`'s `body`, that `additionalProperties: { "not": {} }` closes an intersection as `false` does, and that under `unevaluatedProperties` only a `dependentRequired` is narrowed to the keys it allows, as a `dependentSchemas` beside it leaves the object open.
