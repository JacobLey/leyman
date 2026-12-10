---
"genever": patch
---

An `additionalProperties` no value is valid for allows no other key, as `additionalProperties: false` does: `{ "not": {} }` (which JSON Schema defines to behave as `false`), `{ "not": true }`, or a schema whose keywords contradict each other. So `{ "properties": { "a": { "type": "string" } }, "required": ["a"], "additionalProperties": { "not": {} } }` is `{ a: string }`, where it was `{ a: string } & { [key: string]: string }`, which accepted `{ a: 'x', b: 'y' }`. This also applies to Juniper's `neverSchema()`, whose own type still gives other keys the properties' types.
