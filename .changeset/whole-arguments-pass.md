---
"test-chain-core": minor
---

Hooks, tests and suites pass every argument besides the callback on to the framework as it is, such as Vitest's options and timeouts, and the callback the framework gets keeps the name of the one declared. A test or suite without a callback goes to the framework untouched.
