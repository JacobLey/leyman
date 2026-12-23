---
"mocha-chain": patch
---

A hook passed as a named function is reported by that name, as in Mocha (`"before each" hook: insertUser`), and a test without a callback is reported as pending, rather than failing its file.
