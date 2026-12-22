---
"juniper": patch
---

A schema derived from a definition (`define`) by dropping a constraint is written inline, as documented. It was written as a `$ref` to the definition, which still had the constraint: `User.partial()` kept every property required, and `User.omit([...])` with every property named kept them all. So did OpenAPI 3.0 output that stopped accepting `null` with `.not(nullSchema())`. Committed output changes for such schemas.

The same change after `.ref(path)` can't be written beside the `$ref`, whose neighbours can only add constraints, so `toJSON()` throws and names the keywords. It returned the bare `$ref` before.
