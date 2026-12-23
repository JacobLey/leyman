---
"@leyman/eslint-config": patch
---

Six more problems are reported once: a `match` that should be `exec`, a regex that should be `startsWith` or `endsWith`, `delete` on an array element, `sort` without a comparator, a named import of `default`, and a `var` used outside its block. Each came from two or more rules saying the same.
