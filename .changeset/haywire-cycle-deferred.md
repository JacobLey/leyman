---
"haywire": patch
---

- `HaywireCircularDependencyError`'s message says how to fix a cycle: mark one of its dependencies `.deferred()`, and, where it closes through a supplier, put a singleton on it or a request scope with every supplier propagating scope. The README now says first that `container.check()` needs a `.deferred()` dependency on every cycle, since a supplier alone doesn't break one.
