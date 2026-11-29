---
"vitest-chain": patch
---

The README states how vitest-chain differs from mocha-chain (no hook titles, no `done` or Mocha `this`, none of Mocha's aliases, async `describe` callbacks), and up front that it requires Vitest's `sequence.hooks: 'list'`: under the default `stack`, nothing fails until an after hook is chained from another.
