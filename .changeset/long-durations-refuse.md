---
"lease-cache": minor
---

A duration too long to work is refused with a `LeaseCacheDurationError`. A `pollMs` above 2,147,483,647 checked every millisecond, as Node.js fires a longer timer at once, and a `ttlMs` past what Valkey accepts looked like Valkey failing.

A stored value that isn't JSON makes a read reject with the new `LeaseCacheEntryError`, which names the key, rather than with a bare `SyntaxError`. It means something else writes under the cache's prefix.
