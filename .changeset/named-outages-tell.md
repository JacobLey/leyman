---
"lease-cache": minor
---

When Valkey fails, reads and `invalidate()` reject with a `LeaseCacheUnavailableError`, and `onUnavailable` is called with one. The client's own error, which they gave before, is its `cause`. A cache in front can now tell an outage from an error of the loader, of a `ttlMs` function or of a refused key, which need no fallback.
