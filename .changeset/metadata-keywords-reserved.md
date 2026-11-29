---
"juniper": minor
---

`.metadata()` rejects every JSON Schema keyword, not only some of them: `contains`, `additionalProperties`, `propertyNames`, `$ref`, `minContains`, `unevaluatedItems` and the rest of JSON Schema 2020-12, plus `definitions`, `dependencies`, `additionalItems`, `$recursiveRef` and `$recursiveAnchor` from earlier drafts and OpenAPI's `discriminator`. Metadata with one of those keys reached the output and changed what the schema accepts. This is a bug fix, but calls that were accepted before now fail to compile and throw: use a key that isn't a keyword (e.g. `x-contains`). `$comment` stays allowed, as it never affects validation.
