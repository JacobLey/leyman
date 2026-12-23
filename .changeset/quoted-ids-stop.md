---
"juniper-validator": patch
---

With Ajv's `code.source` or `code.process` option, `makeValidator` throws for an `$id` holding `*/`. Ajv writes the `$id` into a comment of the code it runs, which `*/` would end, so the rest ran as code. `standaloneModule` already threw for one. It also takes a schema with an array of more than about 120,000 values now, such as a long `enum`, where it threw a `RangeError`.
