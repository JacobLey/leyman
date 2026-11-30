---
"pg-dolly": minor
---

`dumpSchema()` passes the URL's password to `pg_dump` in `PGPASSWORD` instead of on its command line, where any user of the machine could see it, and where a failing `pg_dump` (say, a `data` table that doesn't exist) put it in the error, and so in CI logs. A `password` query parameter is moved the same way.

A failure now rejects with the new `PgDollyDumpError`, which has `exitCode` and a message with what `pg_dump` printed, but not the URL. A `url` that isn't a URL, or whose password isn't valid percent-encoding, rejects with it too, without repeating what was passed.
