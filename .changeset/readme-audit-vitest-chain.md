---
"vitest-chain": patch
---

The README says that a hook returning a `Promise` of a number, string or boolean (such as `beforeEach(() => db.insert(user))`) compiles but fails with `HookContextError`, and that Vitest 5 or later is required.
