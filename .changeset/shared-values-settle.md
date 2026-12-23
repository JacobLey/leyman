---
"haywire": minor
---

Requests that share a value whose deferred dependencies are still being created no longer hang, leak or keep a broken value.

- Concurrent `getAsync()` calls for singletons that defer each other could wait for each other forever. An async eager value could reach a provider as an internal promise, or be created twice.
- When a deferred dependency failed, a singleton built from the one that needed it stayed cached with a promise that had rejected. Everything built from it is now created again by the next request, in sync and async containers.
- `preloadAsync()` waits for every singleton it started before it rejects, so `disposeAsync()` disposes them all.

A value is now handed out as soon as its provider has returned. `getAsync()` still waits for every deferred dependency its value relies on, also one that a concurrent request is creating, and rejects if one fails. A supplier called at that moment doesn't wait, so the deferred promise in what it returns can still reject.

A sync supplier called before the async eager value it needs exists throws the new `HaywireNotCreatedYetError`, rather than returning a promise in place of the value.
