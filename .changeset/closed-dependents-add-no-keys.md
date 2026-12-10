---
"genever": patch
---

A dependent (`dependentSchemas`, `dependentRequired` or `dependencies`) of an object that `additionalProperties` closes can't add a key the object rejects, as `additionalProperties` only reads the `properties` and `patternProperties` beside it (JSON Schema 2020-12 §10.3.2.3). So `{ "properties": { "foo2": {} }, "dependentSchemas": { "foo2": { "properties": { "bar": {} } } }, "additionalProperties": false }` is `{ foo2?: unknown } & ({ foo2?: never } | {})`, where it was `{ foo2?: unknown } & ({ foo2?: never } | { bar?: unknown })`, which accepted `{ foo2: 1, bar: 2 }`. A dependent that requires such a key makes its property `?: never`. The same goes for `unevaluatedProperties: false` without `allOf` members or a `$ref`.
