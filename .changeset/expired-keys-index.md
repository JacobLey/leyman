---
"idempotency-keys": patch
---

`PostgresStore`'s `deleteExpired()` can use an index on `expires_at`, if you add one, instead of reading the whole table. It compared with `clock_timestamp()`, which no index serves, and now with `now()`. A deletion inside a long transaction leaves rows that expired since it began.

The README and docs now say plainly that a server that dies after its handler's write, and before the response is stored, makes a retry write twice. The docs show how to claim the key, write, and store the response in one Postgres transaction, so that can't happen. They also cover what a database failover loses, DynamoDB global tables, retried `FormData` bodies, and Hono turning a handler's error into a stored `500`.
