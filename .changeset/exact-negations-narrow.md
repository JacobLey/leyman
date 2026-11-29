---
"genever": patch
---

A `not` narrows a type only by a schema its type is exact for: `type`, `const`, `enum`, `nullable` and annotations, and keywords of a type none of its values have. A `not` of a schema genever only approximates, such as `oneOf` (read as `anyOf`), `if`, a `$ref`, or `pattern` beside a string `const`, leaves the type as it is, where `{ "not": { "oneOf": [{}, {}] } }`, which accepts every value, was `never`, and `{ "enum": ["a", "b"], "not": { "const": "a", "pattern": "b" } }` left out `"a"`.
