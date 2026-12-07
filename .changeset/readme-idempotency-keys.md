---
"idempotency-keys": patch
---

The README's "Without fetch" example used `return` at the top level of a module, which doesn't compile; it is now the body of a function. Type-check the README's examples against the package's types.
