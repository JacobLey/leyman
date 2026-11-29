---
"pg-dolly-schema": patch
---

Say in the README that `--data` rows are dumped as they are, so they must be the same on every run: a migrations table with `applied_at timestamptz DEFAULT now()` (or Prisma's and Kysely's tables) makes `--check` fail every time. It shows a plain-SQL migrations table that works. It also says that each distinct dump leaves a pg-dolly template behind for a day, rather than every database being dropped, and how to drop them sooner.
