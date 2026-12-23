---
"juniper": patch
---

`enumSchema()` without values renders as `{ not: {} }`, which nothing matches, as it already did for OpenAPI 3.0. It was `{ enum: [] }`, which Ajv refuses to compile.
