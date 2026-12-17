---
"lamassu": minor
---

Implements version 0.2 of the lamassu specification. Breaking, before 1.0: a policy names `lamassu: '0.2'`, and 0.1 documents are refused.

- Renames: a view's `near` rules are `boundary` rules (the builder's and the document's `boundary` key, a verdict's `decidedBy.kind: 'boundary'`, `describePolicy`'s `boundary` list, and `checkBoundaryCoversAllow` in `lamassu/testing`), and an op's `after: { mustRead }` is `after: { keepsVisible }`.
- Strings must be well-formed Unicode: a lone surrogate in a policy is a shape error, in a row or loaded value a value of the wrong type, and in a principal's subject a usage error.
- A `timestamp` takes a safe `bigint`, as an `integer` does, so a `bigint` column of epoch milliseconds goes to the gate as a driver returns it.
- `lamassu/postgres` binds a `timestamptz` column, or a record fact's field, as `{ column, as: 'timestamptz' }`, and compares it as the floor of its epoch milliseconds, as the gate reads a `Date`, rewriting the other side of each comparison so an index on the column still serves.
- `describePolicy` shows each op's `mayLoseVisibility` reason.
- Ordered pages: `page` takes `order`, a list of `{ column, direction, nulls? }` over key columns and the required views' columns, then by key. A cursor is a position, the key and the order's values, so the next page starts after the last row looked at even when that row was deleted, and a `{ keys }` fetcher hands back those columns with each key. `lamassu/postgres`'s `page` takes the same `order` in place of its `'asc' | 'desc'`, writes `NULLS FIRST` or `LAST` for each nullable column, and orders a `timestamptz` column by its millisecond. A fetcher's request now carries `order` too (`[]` without one).
