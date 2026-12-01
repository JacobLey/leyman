---
"juniper": minor
---

- Declare Standard Schema `types` on every schema's `['~standard']`, so `StandardJSONSchemaV1.InferInput` and `InferOutput` give the schema's type. A schema passed where one of a different type is expected now fails to compile.
- `.metadata()` rejects every JSON Schema keyword (2020-12, earlier drafts' `definitions`, `dependencies` and others, and OpenAPI's `discriminator`) at compile time and by throwing. Use a key that isn't a keyword, e.g. `x-contains`. `$comment` is still allowed.
