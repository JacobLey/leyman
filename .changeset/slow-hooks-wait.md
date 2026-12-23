---
"vitest-chain": minor
---

Hooks, tests and suites take Vitest's own options, in the same places: `beforeAll(startDb, 60_000)`, `test(name, { retry: 2 }, fn)`, `describe(name, { timeout }, fn)`. They were a type error, and ignored in JavaScript. A test without a callback is reported as still to be written, rather than failing its file.
