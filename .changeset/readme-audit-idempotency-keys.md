---
"idempotency-keys": patch
---

The README says that `handle()` and `begin()` reject with `IdempotencyKeysOptionError` for an empty or not well-formed scope, operation or key, that an empty or over 63-byte Postgres table or channel name throws (or rejects) with it, that a replay's header names are lower case, and lists `DynamoDbStore` among the stores `store` takes.
