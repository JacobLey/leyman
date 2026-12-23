---
"juniper-arbitrary": patch
---

Objects reach `minProperties` through `patternProperties` when nothing else is allowed: more than 3 needed used to give up after 1000 attempts. `minProperties` beyond the names that `propertyNames` allows now throws `UnsatisfiableSchemaError` when generating, where it retried forever.
