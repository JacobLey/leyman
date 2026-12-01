---
"idempotency-keys": patch
---

- `computeFingerprint()` (and so `handle()`) changes the case of ASCII letters only in methods and named headers, as `fetch` does, and orders named headers by their UTF-8 bytes. Only a server's own non-ASCII names hash differently.
- `computeIdentity()` and `computeFingerprint()` reject input that isn't well-formed Unicode (a lone surrogate) with `IdempotencyKeysOptionError`. `new IdempotencyKeys()` rejects such a `fingerprintHeaders` name.
- `computeFingerprint()` never hashes a `GET` or `HEAD` request's body.
- `ValkeyStore`: passing an ioredis client itself is a type error, and a connection replying with text fails the first claim with `IdempotencyKeysReplyError`.
