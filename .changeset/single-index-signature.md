---
"genever": patch
---

An object whose `patternProperties` and `additionalProperties` both allow any value under any key, such as `{ "patternProperties": { "^[a-z]+$": true }, "additionalProperties": true }`, has one `[key: string]: unknown` index signature, where it had two, which TypeScript rejects as a duplicate index signature.
