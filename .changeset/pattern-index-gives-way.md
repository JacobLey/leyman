---
"genever": patch
---

A `patternProperties` index signature keyed by any string gives way to the one of `additionalProperties`, which already allows its values, where `{ "patternProperties": { "^[a-z]+$": { "type": "string" } }, "additionalProperties": { "type": "number" } }` rejected `{ "A": 1 }`, as TypeScript applied both signatures to every key.
