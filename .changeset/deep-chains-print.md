---
"unknown-error": patch
---

`formatError` no longer throws `RangeError: Invalid string length` on a cause chain thousands of levels deep with `maxDepth: Infinity`. Indentation stops growing at level 32, so the output grows in proportion to the depth rather than its square.
