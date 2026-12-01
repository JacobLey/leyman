---
"pg-dolly": minor
---

- `dumpSchema()` passes the URL's password (or a `password` query parameter) to `pg_dump` in `PGPASSWORD` rather than on its command line, so it no longer shows in process lists or errors.
- A failure rejects with the new `PgDollyDumpError`, which has `exitCode` and `pg_dump`'s output but not the URL. A `url` that isn't a URL, or has an invalid percent-encoded password, rejects with it too.
