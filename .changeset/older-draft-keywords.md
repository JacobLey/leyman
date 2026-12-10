---
"genever": patch
---

The keywords JSON Schema added in 2019-09 and 2020-12 (`dependentRequired`, `dependentSchemas`, `prefixItems`, `minContains`, `maxContains`, `unevaluatedProperties` and `unevaluatedItems`) are ignored in a schema whose `$schema` is draft-04, draft-06 or draft-07, or inside one, and in OpenAPI 3.0, as validators of those dialects ignore them. So `{ "$schema": "http://json-schema.org/draft-07/schema#", "type": "object", "properties": { "a": { "type": "string" } }, "unevaluatedProperties": false, "minProperties": 2 }` is `{ a?: string }` (with `openObjects`, `{ a?: string; [key: string]: unknown }`), where it was `never`, though a draft-07 validator accepts `{ "a": "x", "b": "y" }`. Strict mode fails on each as an unknown keyword, as it does on `nullable` outside OpenAPI 3.0.
