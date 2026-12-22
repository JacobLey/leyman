---
"genever": patch
---

An object with `additionalProperties: true` (or `patternProperties`) keeps the keys of closed objects beside it when another part of the schema names them too. Strict mode said such a schema has no valid value, and with strict mode off the property was dropped, or the type was `never`. For example, a base schema with `additionalProperties: true` and an `anyOf` of closed branches, extended by an `allOf` member that requires a key of one branch.
