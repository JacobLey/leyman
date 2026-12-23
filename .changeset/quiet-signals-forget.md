---
"static-emitter": patch
---

`on()`, `once()` and `next()` with a signal leave nothing on it once their listener is gone. Each call used to leave an abort listener behind until the signal aborted, so a loop of `next()` with a signal that lives as long as the process kept growing, and got slower with every call: 20,000 of them took 40 seconds, and now take 20 milliseconds.
