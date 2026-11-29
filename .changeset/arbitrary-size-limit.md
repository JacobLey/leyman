---
"juniper-arbitrary": patch
---

Throw `UnsatisfiableSchemaError` while building when a value would need more than 100,000 items, characters or properties (`minItems`, `minContains`, `minLength`, `minProperties`), instead of running out of memory or failing inside fast-check.
