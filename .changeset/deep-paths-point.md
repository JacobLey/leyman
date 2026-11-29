---
"juniper-arbitrary": patch
---

Point an `UnsatisfiableSchemaError`'s `path` at the part of the schema that rules out every value, such as `#/properties/a/properties/b/items`, rather than always at `#` when nothing can match. A definition reached from several places is named where it is required.
