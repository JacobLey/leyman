---
"juniper": patch
---

- Lower the optional `eslint` peer range to `^10.0.0`, the oldest ESLint 10 its rules are tested with.
- Numeric keywords throw a `RangeError` naming the keyword for a value JSON Schema disallows: `multipleOf` takes a finite number above 0, bounds a finite number, and length and count keywords a non-negative integer. `maximum(Infinity)` and `minimum(-Infinity)` still set no limit.
- A nullable schema stays nullable when parts of its `allOf`, `anyOf`, `oneOf`, `not` or `if` accept `null` untyped (`nullSchema()`, an `enumSchema()` with `null`, `mergeSchema()`, `customSchema()`). A nullable `nullSchema()` no longer repeats `null` in `type`.
- A nullable reference is emitted as `anyOf` the `$ref` and `null` in OpenAPI 3.0, rather than `nullable` beside `allOf`, and so is a `.ref(path)` that is only made nullable in JSON Schema 2020-12.
