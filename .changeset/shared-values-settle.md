---
"haywire": minor
---

Requests that share a value whose deferred dependencies are still being created no longer hang, leak or keep a broken value.

- Concurrent `getAsync()` calls for singletons that defer each other could wait for each other forever. An async eager value could reach a provider as an internal promise, or be created twice.
- When a deferred dependency failed, a singleton built from the one that needed it stayed cached with a promise that had rejected. Everything built from it is now created again by the next request, in sync and async containers.
- `preloadAsync()` waits for every singleton it started before it rejects, so `disposeAsync()` disposes them all.

**One guarantee is weaker.** A request that met a value still waiting for its deferred dependencies used to wait for them, so it never got a value whose deferred dependency then failed. Waiting in every request is what caused the hang. `getAsync()` still gives that guarantee, also for a dependency that a concurrent request is creating. A supplier no longer does: it gives the value as soon as the value's provider has returned, and a deferred promise in it can still reject. Handle that rejection where the promise is awaited.

A sync supplier called before the async eager value it needs exists throws the new `HaywireNotCreatedYetError`, rather than returning a promise in place of the value.
