---
"lamassu": patch
---

The Postgres translator's `page` checks the types of `after`'s key columns, as the gate checks a page's `after`: a key column of another type, or null, is a `LamassuUsageError` naming the column, rather than a parameter the database rejects or compares wrongly. An `after` that isn't an object is one too. A `bigint` or `Date` key value is passed as the number rules read, as the rest of the scope's values are.
