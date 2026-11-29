---
"pg-dolly-schema": patch
---

A failing `pg_dump` (say, a `--data` table that doesn't exist) no longer prints the password in `DATABASE_URL`: the CLI prints `pg_dump`'s error, without a stack trace, and exits with code 1. `snapshotSchema()` rejects with pg-dolly's `PgDollyDumpError`.
