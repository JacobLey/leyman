---
"lease-cache": patch
---

Document in the README that `undefined` is the only loaded value checked at runtime, so a `Date` in a value typed `any` is cached as a string while the read that loaded it returns the `Date`.
