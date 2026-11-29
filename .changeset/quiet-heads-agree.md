---
"idempotency-keys": patch
---

Follows the spec's clarifications, where it and the Go implementation disagreed on requests no `fetch` server receives:

- `computeIdentity()` and `computeFingerprint()` reject a scope, operation, key, method, target or named header that isn't well-formed Unicode (a lone surrogate) with `IdempotencyKeysOptionError`, where they hashed it as `U+FFFD`, colliding with a real `U+FFFD`. `new IdempotencyKeys()` rejects such a `fingerprintHeaders` name.
- `computeFingerprint()` never hashes a `GET` or `HEAD` request's body, which `fetch` can't carry.

`ValkeyStore` catches a connection that replies with text sooner: passing an ioredis client itself, whose `eval` decodes replies as text, is a type error, and any connection replying with text fails the first claim with `IdempotencyKeysReplyError`, rather than the first replay after responses were stored.

The README now gives a waiting request's poll interval, says `begin()` returns a replay's response as stored (send it with `Idempotent-Replayed: true` added), completes the "Without fetch" example, and documents how a named `host` follows an absolute-form target and that Node.js's `fetch` upper-cases `query`.
