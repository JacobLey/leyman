---
"juniper": patch
---

OpenAPI 3.0 output keeps its promise to accept at least what the 2020-12 schema does when a keyword 3.0 lacks is used inside `not`, `if` or `oneOf`. Dropping the keyword there made the schema stricter: `objectSchema().not(objectSchema().patternProperties('^x-', ...))` became `not: {}`, which rejects everything. Such a `not` is now left out, as is the `then` of such an `if` (its `else` stays), and a `oneOf` whose branches could then overlap becomes an `anyOf`. Output changes only for these schemas.
