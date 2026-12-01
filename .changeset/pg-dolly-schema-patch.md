---
"pg-dolly-schema": patch
---

- A failing `pg_dump` no longer prints the password in `DATABASE_URL`: the CLI prints `pg_dump`'s error without a stack trace and exits with code 1, and `snapshotSchema()` rejects with pg-dolly's `PgDollyDumpError`.
