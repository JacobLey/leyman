---
"pg-dolly": patch
---

`connect()` leaves the databases of other roles alone, rather than failing on one it can't drop. When another role built the template with the same prefix, `template()` rejects with a `PgDollyTemplateOwnerError`, which says to use another prefix.
