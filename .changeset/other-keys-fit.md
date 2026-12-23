---
"genever": minor
---

`patternProperties` with a pattern that isn't a literal prefix, suffix or substring no longer rejects the object's other keys. TypeScript can only give such a pattern an index signature of every key, which then rejected each property of another type: `{ "properties": { "name": { "type": "string" } }, "patternProperties": { "^[a-z]+_id$": { "type": "integer" } }, "additionalProperties": false }` was `{ name?: string } & { [key: string]: number }`, which no object with a `name` is. The index signature now allows the values of every key: `string | number` here, and `unknown` without `additionalProperties`. A pattern of any key, such as `.*`, keeps its own type.
