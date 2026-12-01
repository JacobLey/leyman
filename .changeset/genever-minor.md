---
"genever": minor
---

- `unevaluatedProperties: false` closes an object like `additionalProperties: false` when the evaluated keys are known from the schema alone. Beside `anyOf`, `oneOf`, `if`, `dependentSchemas` or a schema in `dependencies`, the object stays open.
- Add the `openObjects` option (`--open-objects`), off by default: an object schema without `additionalProperties` gets an index signature, `[key: string]: unknown`, so every value the schema accepts type-checks.
