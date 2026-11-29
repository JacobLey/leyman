---
"idempotency-keys": patch
---

`computeFingerprint()` (and so `handle()`) compares cases in ASCII letters only, as `fetch` does: a method upper-cases to one of the six normalized methods only by its ASCII letters (`poſt` and `poﬆ` stay as they are, where they hashed as `POST`), and a named header lower-cases only its ASCII letters (the Kelvin sign `K` no longer names the `k` header). Named headers are hashed in byte order of their UTF-8, as the spec says, where non-ASCII names were in UTF-16 order. Methods and header names a request can carry are ASCII, so only a server's own non-ASCII names hash differently.
