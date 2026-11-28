---
"@leyman/eslint-config": minor
---

Tests are held to a new rule, `leyman/no-conditional-in-test`, which reports `if`, `switch`, conditional expressions and `catch` in a test's body (the callback passed to `it`, `test`, `specify` or `xit`, including mocha-chain and vitest-chain chains such as `withDb.test(...)`). A test that branches runs only one of its paths, without saying which. Functions defined inside a test, such as a fake implementation, aren't checked, and `try`/`finally` is allowed. Code that used to pass may now fail: split such tests, register a test per case, or assert errors with `.throw()` and `rejectedWith()`.
