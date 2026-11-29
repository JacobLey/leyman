---
"iso-crypto": patch
---

`randomBytes` rejects with the same `RangeError` on Node.js and in the browser for a `size` below 0, above 2,147,483,647 or `NaN`. The browser returned no bytes for `NaN`, and tried to allocate any size past `node:crypto`'s limit.
