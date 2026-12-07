---
"mocha-chain": patch
---

The README and the shipped skill say that a hook returning a `Promise` of a number, string or boolean (such as `beforeEach(() => db.insert(user))`) compiles but fails with `HookContextError`, and that Mocha 12 or later is required. The skill no longer suggests typing `this` by hand.
