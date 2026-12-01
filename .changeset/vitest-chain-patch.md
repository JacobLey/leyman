---
"vitest-chain": patch
---

- A hook or test chained from a handle used outside the suite that declares its hook (and suites nested in it) fails with `HookOrderError`, instead of getting the wrong context or timing out. A parent's `afterAll` may chain from a nested suite's `afterAll`.
- Lower the `vitest` peer range to `^5.0.0`, the oldest Vitest 5 it is tested with.
- Tests may return any value, as in Vitest, so `() => expect(x).toBe(1)` compiles.
