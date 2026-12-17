# lamassu

## 0.2.0

### Minor Changes

- 008a70a: Implements version 0.2 of the lamassu specification. Breaking, before 1.0: a policy names `lamassu: '0.2'`, and 0.1 documents are refused.
  
  - Renames: a view's `near` rules are `boundary` rules (the builder's and the document's `boundary` key, a verdict's `decidedBy.kind: 'boundary'`, `describePolicy`'s `boundary` list, and `checkBoundaryCoversAllow` in `lamassu/testing`), and an op's `after: { mustRead }` is `after: { keepsVisible }`.
  - Strings must be well-formed Unicode: a lone surrogate in a policy is a shape error, in a row or loaded value a value of the wrong type, and in a principal's subject a usage error.
  - A `timestamp` takes a safe `bigint`, as an `integer` does, so a `bigint` column of epoch milliseconds goes to the gate as a driver returns it.
  - `lamassu/postgres` binds a `timestamptz` column, or a record fact's field, as `{ column, as: 'timestamptz' }`, and compares it as the floor of its epoch milliseconds, as the gate reads a `Date`, rewriting the other side of each comparison so an index on the column still serves.
  - `describePolicy` shows each op's `mayLoseVisibility` reason.
  - Ordered pages: `page` takes `order`, a list of `{ column, direction, nulls? }` over key columns and the required views' columns, then by key. A cursor is a position, the key and the order's values, so the next page starts after the last row looked at even when that row was deleted, and a `{ keys }` fetcher hands back those columns with each key. `lamassu/postgres`'s `page` takes the same `order` in place of its `'asc' | 'desc'`, writes `NULLS FIRST` or `LAST` for each nullable column, and orders a `timestamptz` column by its millisecond. A fetcher's request now carries `order` too (`[]` without one).

### Patch Changes

- ee0c4d3: Hardening from an audit:
  
  - `authorizeMany` finds a key written twice in one pass, so tens of thousands of keys no longer take seconds.
  - A gate reads each field of its principal once, into a frozen copy it plays and audits: a principal whose fields are getters, or that is changed after `createGate`, can no longer be checked as one kind and played as another.
  - A `Date` is copied from the time the rules read, so a subclass whose `getTime()` disagrees with the time it holds is returned as decided.
  - `unsafeBypass` copies the rows before it awaits the audit sink, so it returns the rows it audited.
  - `unsafeRawWrite` and `unsafeUncheckedAggregate` throw `LamassuUsageError` for a callback that isn't a function before they spend the gate or audit, as `apply` does for its applier.
- 7cbbc48: `fromKeys` fails with a `usage` error, as the specification says, when a key handed to it isn't an object; it was a `row` error.
- 18f87de: The Postgres translator's `page` checks the types of `after`'s key columns, as the gate checks a page's `after`: a key column of another type, or null, is a `LamassuUsageError` naming the column, rather than a parameter the database rejects or compares wrongly. An `after` that isn't an object is one too. A `bigint` or `Date` key value is passed as the number rules read, as the rest of the scope's values are.

## 0.1.1

The first published version. npm never reuses a version number, and `0.1.0` was published and unpublished under this name by its previous owner, so this release is `0.1.1`.

### Minor Changes

- 83bb522: First release: an authorization gate that checks every row before the application sees it. Policies are plain data in a small closed language, written with a typed builder or imported from a file, and checked against a published JSON Schema. A gate loads the facts rules read in batches, tier by tier, only for rows that still need them; deny rules always win, and a rule whose facts are missing or null never grants access; `explain` returns verdicts naming the deciding rule. A policy's rules also derive the scope of rows a principal may see, which `lamassu/postgres` translates into SQL for pages and counts, and writes are authorized on exactly the columns they change before your own client applies them. `lamassu/testing` checks a data layer against the policy under any test runner. It implements version 0.1 of the lamassu specification.
