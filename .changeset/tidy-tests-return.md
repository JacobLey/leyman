---
"mocha-chain": patch
---

Tests that don't declare `done` may return any value, as in Mocha, so an expression body such as `() => expect(x).to.equal(1)` compiles. It was a type error (`TS2769`) unless the value was `void` or a `Promise<void>`. A test that declares `done` still can't return a truthy value.
