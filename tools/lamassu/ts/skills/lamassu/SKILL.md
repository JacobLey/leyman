---
name: lamassu
description: Gating reads and writes with lamassu (which gate call takes rows from where, what a loader, fetcher and applier must do, where a gate is made, and how tests hold a data layer to the policy)
---

# lamassu

A policy says which **views** (sets of columns) of each resource a principal may see and which writes it may make. A gate is made per request for one principal, and every row the app reads or writes goes through it. Reference: the package's [README](https://github.com/JacobLey/leyman/blob/main/tools/lamassu/ts/README.md), and the guides on the [docs site](https://jacobley.github.io/leyman/packages/lamassu/).

The gate checks what it is handed. Everything here is a place where code around it can hand it the wrong thing and still compile.

## One gate per request

- Make the gate in the request (`createGate(policy, { principal, now, audit, sources })`), never at module level: it keeps every row and fact it loads for its lifetime, and a load that failed stays failed.
- A job that walks a whole table makes a gate per chunk, not one for the walk: nothing a gate loaded is dropped before the gate is, so its memory grows with every row it has decided.
- `now` is epoch milliseconds, read once (`Date.now()`); rules compare timestamps with it. `audit` is required, and each call awaits it: a sink that rejects fails the call.
- A write's gate is made inside the write's transaction, from loaders that lock what they read. `apply` spends the gate: the next step makes a new one.

## Which call takes which rows

| Rows                                                           | Call                                                |
| -------------------------------------------------------------- | --------------------------------------------------- |
| selected from the resource's own table, every column as stored | `filter`, or `require` to throw                     |
| from a join, a raw query or an ORM's relation loading          | `fromKeys`, with a required `mode`                  |
| a page or count                                                | `page`, `countVisible`                              |
| a cache or search index                                        | `fromCopies`, then `read` what comes back `recheck` |
| one row by key                                                 | `read`                                              |

- A joined row can carry one row's key with another's columns, and `filter` would check the first and return the second. Hand `fromKeys` the keys instead: it loads the rows itself.
- Return rows from the data module as `unchecked(rows)`, and keep the database client inside that module (the README has the `no-restricted-imports` rule), so nothing reads a row the gate hasn't seen.
- Every read asks for views by name, `{ views, optional }`. There is no "all columns".
- A call refuses a request field it doesn't take (`LamassuUsageError`), so a misspelled option fails instead of being ignored.

## Rules

- A row is allowed a view when an allow rule holds and no deny rule does. Unknown (a null, a missing source, a view outside a scope) always resolves against access.
- Test `$.isNull(...)` before reading a nullable column or fact where null should mean "no": a comparison with null is unknown, and an unknown deny rule holds.
- A fact only allow rules read may be left without a source, and its rules then never hold. Nothing throws: a row that is hidden for no visible reason is usually this. `gate.explain` names it (`missing-source`).
- A hierarchy is a set fact the loader reads (an org's ancestors from a closure table, the row itself included), never a recursive rule.
- `$.unsafeCode` can't become a query and can't be decided on a stale copy. Use it last.

## Loaders

- A row fact loader gets a batch of keys and returns one `{ key, value }` per key, in any order. A key a query found no row for still needs its answer, so map over `keys`, not over the rows. `null` is an answer; leaving a key out, answering one twice or one it wasn't asked for, or a value of the wrong type, throws `LamassuLoaderError`.
- A resource's `load` returns one row or `null` per key, in the order of the keys.
- Answer from one query per batch, not one per key.
- A scope (and `page` and the counts) calls its viewer fact loaders one at a time unless the gate's `loadConcurrency` (Go: `LoadConcurrency`) is raised. Leave it at 1 for loaders bound to one connection or transaction; raise it only for loaders on a pool, to at most the pool's size.
- A fact declared with a `relation` must be answered as its table would answer: the translator writes the same rule as SQL from that declaration, and `checkRelation` compares the two.
- Hand the gate values as the database writes them back (`int8` parsed to `bigint`, a `uuid` in lower case, text columns with a deterministic collation): the gate compares strings by code unit.

## Pages

- `views`, `cursor` and `maxFetches` are required. `cursor` is `{ seal, open }` with your own secret for anything a client holds; `'unsafePlain'` shows the last candidate's key and order values, from a row the caller may not see.
- A short or empty page with a `nextCursor` is normal: the page stopped at `maxFetches`. Pass it back as `after` to go on; only a `null` `nextCursor` is the end.
- A cursor belongs to the listing that made it: the same resource, order and direction.
- The fetcher returns candidates after `after`, in the order it was asked for and then by key. Returning too much is slow, never leaky; returning too little hides rows, which `checkCandidates` catches.
- `countExact` works only where `describePolicy` reports the view's scope exact. Otherwise `countVisible`.

## Writes

- Every update is a named op that changes only its groups' columns; a patch can hold nothing else. Add an op rather than widening one.
- `authorize` decides and writes nothing; `apply` hands your applier exactly the rows that were decided. Handle all four outcomes: `approved`, `not-found`, `forbidden`, `invalid`.
- The applier's part:
  - a create only inserts, and returns `null` when the key is taken (`ON CONFLICT DO NOTHING`), never an upsert;
  - an update writes only where the row is still as `before`, and returns `null` when it isn't;
  - `set` may be empty: write nothing and return the row;
  - on `conflict`, roll the transaction back, then retry with a new gate.
- A write no approval can cover (a migration, a backfill) goes through `unsafeRawWrite` with a reason.

## Principals

- An agent acting for a user is `{ kind: 'delegated', user, agent, scope }`, and sees at most what the user does, within `scope`.
- Build a scope with `closeScope(policy, views)`. A scope that lists a view without the views its rules delegate to (`$.visible`) sees less than it names, and nothing closes it for you.
- A `service` reads through a view's `boundary` rules; a view without them allows it nothing.

## Tests

`lamassu/testing` holds the data layer to the policy, under any runner, against the real database:

- `checkCandidates` for every fetcher, and `checkExactCount` for every `countExact`;
- `checkRelation` for every relational fact's loader;
- `accessReport` committed as a file, so a change in who sees what shows in review;
- `compareWithReference` against a model written apart from the policy, for the rules that matter most.

The [documents demo](https://github.com/JacobLey/leyman/tree/main/demos/lamassu-documents) is all of this on Postgres.
