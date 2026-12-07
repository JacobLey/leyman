---
"haywire": patch
---

Fix README examples that didn't compile: the supplier example's `IdMiddleware` called `randomSupplier()` instead of `this.randomSupplier()`, the seed provider's `seed` parameter had no type, the deferred example imported a `defer` named export that `p-defer` doesn't have (it's the default export), the container factory example called `express().get()` without a path and didn't import `createModule`, the modules example didn't import `bind`, the `PickySet` example's `has(2)` was meant to return `false` for a value already added, and two alternative bindings shared the name `userServiceBinding`.
