---
"genever": patch
---

A key of `propertyNames` (an `enum` or `const`) that a `patternProperties` pattern may match also allows the pattern's values, as the pattern applies to it instead of `additionalProperties`. So of `{ "patternProperties": { "^x": { "type": "string" } }, "propertyNames": { "enum": ["xc"] }, "additionalProperties": { "type": "number" } }`, `{ xc: 'a' }` type-checks, where `xc` was `number & string`. A pattern genever reads as `string` gives way to `propertyNames`' templates and keys, as it already did to an index signature of any key: TypeScript applied it to every key, so of `{ "patternProperties": { "[a-z]{2}": { "type": "number" } }, "propertyNames": { "pattern": "^x" }, "additionalProperties": { "type": "string" } }`, `{ x1: 'a' }` was rejected.
