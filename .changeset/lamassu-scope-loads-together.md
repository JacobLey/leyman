---
"lamassu": minor
---

`createGate` takes `loadConcurrency`: how many loads one call may have in flight at once, where they don't depend on each other, which is the viewer facts a `scope` reads, and so those of `page`, `countVisible` and `countExact`. It defaults to 1, which suits loaders bound to one connection, such as a transaction; loaders backed by a pool may raise it to at most the pool's size, which helps when each round trip is slow. A value that isn't a positive safe integer throws `LamassuUsageError`. A scope also asks for every viewer fact it reads even after one fails, and then fails with the error of the first failing fact in the policy's order, rather than stopping at the first failure (SPEC 0.3, section 12).
