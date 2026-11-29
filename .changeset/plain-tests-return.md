---
"vitest-chain": patch
---

Tests may return any value, as in Vitest, so an expression body such as `() => expect(x).toBe(1)` compiles. It was a type error unless the value was `void` or a `Promise<void>`.
