---
"genever": minor
---

The `openObjects` option (`--open-objects`) gives an object schema without `additionalProperties` an index signature, `[key: string]: unknown`, so every value the schema accepts type-checks: TypeScript otherwise rejects `{ b: 1 }`, from a variable, as a `{ a?: string }`. Off by default, so the type stays the one Juniper infers.
