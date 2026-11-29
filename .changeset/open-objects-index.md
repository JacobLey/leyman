---
"genever": minor
---

An object schema without `additionalProperties` allows any other key, as JSON Schema's default does, so its type now has an index signature, `[key: string]: unknown`. Every value the schema accepts is assignable: TypeScript rejected an object sharing no property with a type of only optional properties, so `{ b: 1 }`, from a variable, wasn't a `{ a?: string }`. Reading an undeclared key is now `unknown`, rather than an error. Set `additionalProperties: false` for a type of only the declared properties. A `patternProperties` index signature keyed by any string gives way to the one for other keys, which already allows its values, where `{ "patternProperties": { "^[a-z]+$": { "type": "string" } } }` was `Record<string, string>`, rejecting `{ "A": 1 }`.
