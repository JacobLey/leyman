---
"static-emitter": patch
---

Correct the README: Node.js's `events.once()` and `events.on()` treat a `StaticEmitter` as an `EventEmitter` (use `next()` and `on()` instead), the subclass pattern now shows where a forwarded generic's own events can be emitted, and `next()` notes that `AbortSignal.timeout()` doesn't keep Node.js alive.
