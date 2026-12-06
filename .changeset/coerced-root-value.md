---
"juniper-validator": patch
---

With Ajv's `coerceTypes` option, `validate()` returns the coerced value when the value itself is coerced: `validate('10')` against a number schema returns `10`, not `'10'`, and with `coerceTypes: 'array'`, `validate('a')` returns `['a']`. `is()` and `assert()` can't replace the value they're given, so they no longer accept a value that only matches once coerced: `is('10')` returns `false`, and `assert('10')` throws, pointing to `validate()`. Values inside an object or array were already coerced in place, and still are.
