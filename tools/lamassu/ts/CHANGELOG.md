# lamassu

## 0.3.1

### Patch Changes

- fe64637: A gate costs less per row, in time and in the memory it keeps, deciding exactly what it did before. On the package's benchmark (`nx run lamassu:bench`, loaders answering from memory, so the figures are the gate's own cost), `filter` of 10,000 rows takes about 49 ms rather than 63, `countVisible` of 10,000 about 38 ms rather than 52, `authorizeMany` of 10,000 keys about 120 ms rather than 160, and a gate holds about 172 bytes per row after a `filter` of 100,000 rows rather than 494. Calls that return only rows or counts no longer write a verdict for every row, every empty set and boolean among the row facts a gate memoizes is one shared value, and a gate holds one entry for a row fact's key rather than its load and its value apart.

## 0.3.0

### Minor Changes

- b694dd9: Read calls refuse a request field they don't take, as writes already did: `filter`, `require`, `read`, `explain`, `fromCopies`, `fromKeys`, `scope`, `page`, `countVisible`, `countExact`, `unsafeBypass`, `unsafeUncheckedAggregate` and `unsafeRawWrite` throw `LamassuUsageError` naming the first other field (`A filter request takes optional, views, not "optonal"`), so a misspelt field from a caller without the types fails rather than being ignored. `countVisible` now refuses `optional`, which it decided but never returned, and the messages for `scope` with `optional` and `countVisible` with `order` take the same shape.
- b45e2dc: `createGate` takes `loadConcurrency`: how many loads one call may have in flight at once, where they don't depend on each other, which is the viewer facts a `scope` reads, and so those of `page`, `countVisible` and `countExact`. It defaults to 1, which suits loaders bound to one connection, such as a transaction; loaders backed by a pool may raise it to at most the pool's size, which helps when each round trip is slow. A value that isn't a positive safe integer throws `LamassuUsageError`. A scope also asks for every viewer fact it reads even after one fails, and then fails with the error of the first failing fact in the policy's order, rather than stopping at the first failure (SPEC 0.3, section 12).
- 2a2dc5e: Implements SPEC 0.3, so policy documents name `"lamassu": "0.3"` and 0.2 documents are refused. A `page` or `countVisible` walk remembers each key with every position it was handed at: a key again at a position it had is still a `LamassuLoaderError` (the fetcher didn't advance), but a key again at another position, a row whose order values changed between two fetches of an ordered page, is now skipped (not loaded, decided, counted or returned again, its position still the one the walk goes on from) instead of failing the call. A repeated key now fails the call before its batch is decided. Unordered walks are unchanged.

### Patch Changes

- 6eeed00: Documents that a cursor belongs to the listing that made it (the same resource, order and fetcher): the gate checks a cursor's columns and types, not where it came from, so an app whose clients choose the order should bind its seal to the listing, for example with the order as the cipher's associated data.
- 8a82cf7: Ships `WHY-LAMASSU.md` (the problem, the design decisions and their reasons, the leaks it can't close, and how it compares to other approaches) and links the new docs site pages. Corrects the README's `timestamptz` example (the translator sends the value plus one, `to_timestamp($1 / 1000.0)`), its advice for a Prisma create (`createManyAndReturn` with `skipDuplicates`, since a failed insert aborts a Postgres transaction), and the `Gate` doc comment, which said verdicts are memoized: a row is decided afresh each time.
- 53a0e2d: The test kit (`lamassu/testing`) names rows by their key as the gate reads it, so `checkCandidates`, `compareWithReference`, `accessReport` and the other checks work on rows with `bigint` key columns (which threw `Do not know how to serialize a BigInt`), and a `bigint` and the number it holds name one row. A key column holding a value of another type is a `LamassuUsageError` naming the resource and columns.
- 7c6b8d1: A policy built by another copy of lamassu (two versions installed, or one bundled twice) is still refused, now with a `LamassuUsageError` that says two copies are loaded and that `definePolicy(policy.document, { code })` rebuilds the policy for this copy, rather than only "Expected a policy from buildPolicy or definePolicy".
- 1eb1da7: Ships a skill for coding agents, `skills/lamassu/SKILL.md`: which gate call takes rows from where, what a loader, fetcher and applier must get right, where a gate is made, and how tests hold a data layer to the policy. pnpm (12.11 or later) links it into an agent's skills once approved (`lamassu: { skills: true }` under `permissions` in `pnpm-workspace.yaml`).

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
