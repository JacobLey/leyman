---
"juniper": patch
---

Compositions keep their meaning beside an `allOf` that references a definition or closes an object. A second pattern, multiple, `not`, `anyOf` or condition is written into an existing `allOf` entry to keep the output short, and in two cases that changed what the schema accepts. In OpenAPI 3.0 the entry could be a `$ref`, which ignores the keywords beside it, so the constraint was lost. In 2020-12 it could hold `unevaluatedProperties: false` or `unevaluatedItems: false`, which then allowed what the condition's schemas describe. Both now get an entry of their own, so output changes for these schemas.
