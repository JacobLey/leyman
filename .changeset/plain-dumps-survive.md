---
"pg-dolly": patch
"pg-dolly-schema": patch
---

`dumpSchema()` no longer changes text inside the dump. It used to collapse runs of blank lines everywhere, and drop any line starting with `\restrict`, so a function, default, comment or row holding either came back different from what the database had. Now it only drops the lines that vary from the header and the end, and the rest is as `pg_dump` wrote it.

The blank lines `pg_dump` puts between statements are therefore kept, so an existing `schema.sql` differs from a new dump in blank lines alone, and `pg-dolly-schema --check` fails on it once. Run `pg-dolly-schema` again and commit the file.
