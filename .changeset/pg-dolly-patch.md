---
"pg-dolly": patch
---

- A template's `seed` runs on its own connection after the schema's, so it sees the database's `search_path`. A seed naming a table without its schema, after a `pg_dump` schema, no longer fails with `relation "…" does not exist`.
