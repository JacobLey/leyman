---
"mocha-chain": patch
---

- A hook or test chained from a handle used outside the suite that declares its hook (and suites nested in it) fails with `HookOrderError`, instead of getting the wrong context or timing out. A parent's `after` may chain from a nested suite's `after`.
- Lower the `mocha` peer range to `^12.0.0`, the oldest Mocha 12 it is tested with.
- Tests that don't declare `done` may return any value, as in Mocha, so `() => expect(x).to.equal(1)` compiles.
