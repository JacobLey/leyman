---
"haywire": patch
---

A provider that calls a supplier leading back to its own value, through a deferred dependency, no longer has that value created again.

- The value was created again for every such call, a singleton too, until the stack overflowed. An async supplier now gets the value once the provider has returned, and a sync one throws a `HaywireNotCreatedYetError` that names the path.
- When the provider then failed, an async supplier started it again without end, and the process hung. The supplier now fails with it.

A supplier that is async and propagates scope starts once the code that calls it has returned, as other async suppliers do.
