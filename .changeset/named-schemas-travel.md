---
"xenever": patch
---

A project with `declaration: true` can export a schema. TypeScript failed with "The inferred type of 'order' cannot be named", for generated files too, because `x` didn't export the types some builders return: `x.ElementBuilt`, `x.BigInteger`, `x.List` and `x.Union`.
