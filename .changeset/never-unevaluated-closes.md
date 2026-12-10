---
"genever": patch
---

`unevaluatedProperties: { "not": {} }` (or `{ "not": true }`) closes an object as `unevaluatedProperties: false` does, as JSON Schema defines `false` to behave the same as `{ "not": {} }` (JSON Schema 2020-12 §4.3.2). So with `openObjects`, `{ "properties": { "a": { "type": "string" } }, "unevaluatedProperties": { "not": {} } }` is `{ a?: string }`, where it was `{ a?: string; [key: string]: unknown }`, and it closes an intersection it is in as `false` does. An `allOf` member or `$ref` target with an `additionalProperties` or `unevaluatedProperties` of `{ "not": {} }` no longer leaves `unevaluatedProperties: false` open, as a member with `false` already didn't.
