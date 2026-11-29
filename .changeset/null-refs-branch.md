---
"juniper": patch
---

Emit a nullable reference as `anyOf` the `$ref` and `null` in OpenAPI 3.0, rather than `nullable: true` beside `allOf: [{ $ref }]`. OpenAPI 3.0.3 only lets `nullable` add `null` to a `type` in the same schema, so that form didn't accept `null`, and Ajv refuses to compile it. A `.ref(path)` that is only made nullable gets the same `anyOf`, in OpenAPI 3.0 and in JSON Schema 2020-12, where `null` failed the `$ref` beside it.
