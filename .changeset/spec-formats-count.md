---
"genever": minor
---

OpenAPI's number formats (`{ "type": "integer", "format": "int64" }`, and `int32`, `float` and `double`) pass strict mode, which refused them, as `format` was only allowed on strings. So did most OpenAPI documents, starting with the Petstore example.

OpenAPI 3.0's `nullable: true` follows its specification beside an `enum`. `{ "type": "string", "nullable": true, "enum": ["a", null] }` is `"a" | null`, where strict mode failed as `null` isn't a string. Without `null` in the `enum`, `null` isn't a valid value, so the type no longer includes it, and strict mode fails, as `nullable` has no effect.
