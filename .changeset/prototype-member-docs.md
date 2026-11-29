---
"genever": patch
---

The README says why a property named after a member of `Object.prototype`, such as `toString`, rejects `{}`: TypeScript checks the inherited member against its type, and genever doesn't widen the type to allow it.
