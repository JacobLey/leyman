---
"juniper": patch
---

A schema copies the objects and arrays it is given: `enum`, `default`, `example(s)`, `metadata`, and the `{ value, exclusive }` form of `minimum` and `maximum`. Changing one afterwards, such as pushing to the array passed to `enumSchema`, changed the schema.
