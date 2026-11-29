---
'juniper': minor
---

Declare Standard Schema `types` on every schema's `['~standard']`, so `StandardJSONSchemaV1.InferInput` and `InferOutput` give the schema's type rather than `unknown`. Libraries that accept a Standard JSON Schema can now infer types from a Juniper schema. A Juniper schema passed where a Standard JSON Schema of a different type is expected now fails to compile, as it should have.
