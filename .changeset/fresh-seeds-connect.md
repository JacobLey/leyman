---
"pg-dolly": patch
---

Run a template's `seed` on a connection of its own, after the schema's, so it sees the database's `search_path` (from `settings`, or the server's default). A schema from `pg_dump` (`dumpSchema()`, `pg-dolly-schema`) empties the `search_path` for the rest of its session, so a seed naming a table without its schema failed with `relation "…" does not exist`.
