---
"haywire": patch
---

Types no longer refuse two things that work:

- `withDependencies()` after `withProvider()`, `withAsyncProvider()` or `withConstructorProvider()` accepts a list, supplier or deferred id for a parameter with the plain type: `A[]`, `() => A`, `() => Promise<A>` or `Promise<A>`. It already did when the dependencies came first.
- `container.get()` and `getAsync()` accept a class that is abstract, or has a private constructor, when it is bound.
