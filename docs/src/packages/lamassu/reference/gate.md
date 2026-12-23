---
description: createGate and its options, the sources and loaders it reads through, every method of a gate with its options and results, principals, verdicts, audit entries, approvals, and lamassu's other exports.
---

# Gate API

## `createGate(policy, options)`

Creates a gate for one request: one principal at one `now`. It throws [`LamassuUsageError`](/packages/lamassu/reference/errors#lamassuusageerror) when an option isn't valid or isn't one of these, or a source a deny rule needs is missing, so a gate that couldn't deny never starts. The types catch a missing required source too.

| Option            | Type                                           | Description                                                                                                                                                                                                                                                                                                                                                                                        |
| ----------------- | ---------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `principal`       | [`Principal`](#principals)                     | Who is asking.                                                                                                                                                                                                                                                                                                                                                                                     |
| `now`             | `number`                                       | Milliseconds since the epoch, a safe integer, fixed for the gate. Rules never read a clock.                                                                                                                                                                                                                                                                                                        |
| `sources`         | [`Sources`](#sources)                          | The loaders for facts and rows.                                                                                                                                                                                                                                                                                                                                                                    |
| `audit`           | `(entry: AuditEntry) => void \| Promise<void>` | Receives every [audit entry](#audit-entries). Required. Each call awaits it, so a sink that rejects fails the call. For an unbounded service, a sink that throws fails `createGate`, and one that rejects fails every call.                                                                                                                                                                        |
| `loadConcurrency` | `number`                                       | How many loads one call may have in flight at once, where they don't depend on each other: the viewer facts of a `scope`, `page` or count. A positive safe integer, 1 when omitted. Keep 1 for loaders bound to one connection, such as a transaction, which runs one query at a time; loaders backed by a pool may raise it to at most the pool's size, which helps when each round trip is slow. |

A gate memoizes viewer facts, row facts by key, rows by key and the standings of delegations, for its lifetime, never verdicts. Nothing is dropped before the gate is, so its memory grows with every key it is asked about: a job that walks a whole table makes a gate per chunk, not one for the walk. It may serve concurrent calls, and a key another call is already loading is awaited rather than loaded again. Once it applies a write (`apply` or `unsafeRawWrite`), it is spent, and every later call throws `LamassuUsageError`.

```ts
import { buildPolicy, createGate, defineSchema } from 'lamassu';

declare const workspacesOf: (userId: string) => Promise<string[]>;
declare const documentsById: (ids: readonly string[]) => Promise<
    ({ id: string; workspaceId: string; title: string } | null)[]
>;
const policy = buildPolicy(
    defineSchema({
        subject: 'string',
        facts: { memberWorkspaces: 'set<string>' },
        resources: {
            document: {
                key: 'id',
                columns: { id: 'string', workspaceId: 'string', title: 'string' },
                immutable: ['workspaceId'],
                views: { envelope: ['id', 'title'] },
            },
        },
    }),
    {
        document: $ => ({
            views: {
                envelope: {
                    allow: [$.rule('member', $.in($.col('workspaceId'), $.fact('memberWorkspaces')))],
                },
            },
        }),
    }
);
// ---cut---
const gate = createGate(policy, {
    principal: { kind: 'user', id: 'ada' },
    now: Date.now(),
    audit: entry => console.log(entry),
    sources: {
        facts: {
            // A viewer fact: one value per gate
            memberWorkspaces: async ({ subject }) => (subject === null ? [] : workspacesOf(subject)),
        },
        resources: {
            // Rows by key: one row or null per key, in order
            document: { load: async keys => documentsById(keys.map(key => key.id)) },
        },
    },
});
```

## Sources

```text
sources = { facts: { <viewer fact>: loader ... },
            resources: { <resource>: { load?: loader, facts?: { <row fact>: loader ... } } ... } }
```

| Loader              | Called with       | Returns                                        | Type                                          |
| ------------------- | ----------------- | ---------------------------------------------- | --------------------------------------------- |
| viewer fact         | `(context)`       | the fact's value                               | `ViewerFactLoader<Types, 'memberWorkspaces'>` |
| row fact            | `(keys, context)` | one `{ key, value }` per key, in any order     | `RowFactLoader<Types, 'document', 'share'>`   |
| a resource's `load` | `(keys, context)` | one row, or `null` for none, per key, in order | `ResourceLoader<Types, 'document'>`           |

`context` is `LoaderContext`: `{ subject, now }`, where `subject` is the user whose rights apply (`null` for an unbounded service). Row fact keys are objects of the fact's key columns, distinct; resource keys are objects of the key columns. Both, and `context`, are frozen. An answer's `key` holds the fact's key columns: the key as given, or one made from a row, whose other fields aren't read and which may hold a `bigint` or a `Date` as the row does. Each loader may return its answer or a promise of it. `Types` is `TypesOfPolicy<typeof policy>`, so a data module written apart from `createGate` can type its loaders.

`null` is an answer. A loader that leaves a key unanswered, answers one twice, answers one it wasn't asked for, returns a value of the wrong type, or returns a row whose key isn't the one asked for fails the call with `LamassuLoaderError`. An error a loader throws fails the call unchanged. Either way the keys it was asked for stay failed for the gate's lifetime. `sources`, and every object in it, is a plain object, not an instance of a class, whose methods wouldn't be read. It may not name a fact or resource the policy doesn't declare.

A loader reads the database, not the gate it answers: one that asks its own gate for the fact it is loading waits for itself, and the call never ends. For another row's facts, declare them on that row's resource, or give the loader what it needs from a gate of its own.

`scope`, and `page` and the counts built on it, ask for every viewer fact the scope reads, in the policy's order, even after one fails, and then fail with the error of the first failing fact in that order. Up to `loadConcurrency` of those loads are in flight at once; every other load in a call finishes before the next starts, since each depends on what the last decided.

## Asking for views

Every read call takes the views it asks for as `{ views, optional? }`. `views` lists one or more required views: a row is returned only when all of them are allowed. `optional` lists views reported per row. A returned row holds its key columns and every required view's columns, and `views`, mapping each optional view to `{ granted: true, value }` (the key and that view's columns) or `{ granted: false }`.

Rows you hand in need the key, the columns of the views asked for, and the columns every deny, allow and boundary rule of those views reads, whatever the principal; otherwise the call throws `LamassuRowError`. Rows come back as they were handed in, from the gate's copy of them, so a row of `bigint` ids returns `bigint` ids. Mark rows from your datastore with [`unchecked`](#other-exports); every call takes them as it takes plain rows.

## `gate.filter(resource, rows, { views, optional? })`

Decides each row and returns `{ visible, deniedCount }`: the rows the principal may see, in order, and how many were dropped. For rows selected from the resource's own table with every column as stored.

## `gate.require(resource, rows, { views, optional? })`

Returns every row, in order, or throws [`LamassuDeniedError`](/packages/lamassu/reference/errors#lamassudeniederror) carrying the verdict of every denied row and view. For rows the caller expects to be visible, such as a document's attachments.

## `gate.read(resource, key, { views, optional? })`

Loads one row by key through the resource's `load` and gates it. Returns `{ found: true, value }`, or `{ found: false }` both for a row that doesn't exist and for one the principal may not see. The key must hold exactly the key columns, and the gate must have the resource's `load` (else `LamassuUsageError`). It loads one key per call: for many, use `fromKeys`.

## `gate.fromKeys(resource, keys, { views, optional?, mode })`

Reads only the key columns of each object, loads the rows by key through `load` in one batch, and gates them. For rows a join, a raw query or an ORM returned, where another column may be another row's. `mode` is required:

| `mode`      | Returns                                                                                                                    |
| ----------- | -------------------------------------------------------------------------------------------------------------------------- |
| `'filter'`  | `{ visible, deniedCount }`, as `filter`; a key with no row counts as denied                                                |
| `'require'` | every row, as `require`, or throws `LamassuDeniedError`; a key with no row is denied with a verdict decided by `not-found` |

A key handed in twice gives its row twice. Rows a loader returned are typed as any encoding the gate takes.

## `gate.fromCopies(resource, copies, { views, optional? })`

Decides copies that may be stale (a cache, a search index) without loading them, running only the copy-safe rules. Returns `{ allowed, denied, recheck }`, each in the order handed in: the rows allowed (as `filter` returns them, with the copy's values), and the keys denied, and the keys it can't decide from a copy, to read by key. A row whose optional view can't be decided goes to `recheck`. Copies need only the key, the views' columns and the columns of their copy-safe rules. See [Search copies](/packages/lamassu/guides/search).

## `gate.explain(resource, rows, { views, optional? })`

Returns a [verdict](#verdicts) for every row and view (each row's required views, then its optional ones). Every rule in play is evaluated, loading what that takes, and the decision, deciding rule, `definite` and tier are the same as `filter` gives. See [Explain and audit](/packages/lamassu/guides/explain-and-audit).

## `gate.scope(resource, { views })`

Derives the scope of the views for the principal: a `Scope`, plain data that holds for every row the gate would allow, and for exactly those when `exact` is true. It loads the viewer facts the rules read, and nothing else. It takes required views only (`optional` is a `LamassuUsageError`).

```text
Scope = { resource, views, subject, widened: [{ path, reason }], exact, branches: [Filter ...], filter: Filter }
```

A row is in the scope when some branch holds and `filter` holds. `reason` is `code`, `negated-visible`, `opaque-fact` or `two-row-facts`. See [Scopes and Postgres](/packages/lamassu/guides/scopes).

## `gate.page(resource, options)`

Lists visible rows a page at a time, from candidates your fetcher returns. Returns `{ visible, nextCursor }`.

| Option       | Type                                      | Default | Description                                                                                                                                                                      |
| ------------ | ----------------------------------------- | ------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `views`      | `[view, ...view[]]`                       | —       | The required views.                                                                                                                                                              |
| `optional`   | `view[]`                                  | `[]`    | Views reported per row.                                                                                                                                                          |
| `fetch`      | [`CandidateFetcher`](#candidate-fetchers) | —       | Returns candidate rows, or `{ keys }`.                                                                                                                                           |
| `cursor`     | `{ seal, open }` or `'unsafePlain'`       | —       | How cursors cross to the caller: sealed with your secret, or plain positions for your own code only.                                                                             |
| `limit`      | `number`                                  | —       | The most visible rows to return. A positive integer.                                                                                                                             |
| `after`      | a cursor, or `null`                       | `null`  | Where to start: a sealed string, or with `'unsafePlain'` a position.                                                                                                             |
| `batchSize`  | `number`                                  | `limit` | How many candidates to ask the fetcher for at a time.                                                                                                                            |
| `maxFetches` | `number`                                  | —       | The most fetches a page may make. A positive, finite integer: there is no time budget.                                                                                           |
| `order`      | `{ column, direction, nulls? }[]`         | `[]`    | Columns the fetcher orders by, then by key ascending. Each a key column or a column of a required view, never a set; `nulls` (`'first'` or `'last'`) for a nullable column only. |

A page stops at its `limit`-th visible row, at a batch shorter than `batchSize` (the end), or after `maxFetches` batches. It may hold fewer rows than `limit`, or none, and still have a `nextCursor`. `nextCursor` is `null` at the end, and otherwise names the last candidate looked at, which may be a row the principal can't see. A position is the key, and in an ordered page the key and the order's columns. A cursor `open` throws on, or that opens to something that isn't a position of the resource, fails the call with `LamassuUsageError` before anything is fetched. See [Pages and counts](/packages/lamassu/guides/pages).

## `gate.countVisible(resource, options)`

Counts visible rows over the same walk, with no limit, and returns `{ count, nextCursor }`. Takes `views`, `fetch`, `cursor`, `after`, `batchSize` (required here) and `maxFetches`, and no `order`. A `nextCursor` that isn't `null` means the count stopped after `maxFetches`: pass it as `after` to go on.

## `gate.countExact(resource, { views, count })`

Derives the scope, calls your `count(scope)` (a translator's `count` query, say), and returns its answer, a non-negative integer, without gating any row. It throws `LamassuUsageError` unless [`describePolicy`](/packages/lamassu/reference/policy-language#describepolicy-policy) reports every view's scope exact for the principal's kind, so whether an endpoint can count never depends on who is asking. A `count` that returns anything else is a `LamassuLoaderError`.

## `gate.unsafeUncheckedAggregate(resource, { reason }, run)`

Writes an `unchecked-aggregate` entry to the audit sink, then calls `run()` and returns what it returns. For a fixed query the gate can't check row by row, such as a total across every principal. `reason` is required and non-blank; if the sink rejects, `run` isn't called. See [Aggregates beyond a count](/packages/lamassu/guides/aggregates).

## `gate.unsafeBypass(resource, rows, { reason })`

Writes a `bypass` entry with the rows' keys to the audit sink, then returns the rows unchecked, as handed in. Each row must have a valid key; nothing else of it is read. For migrations and support tools.

## `gate.authorize(resource, request)`

Decides one write, and writes nothing. The request is one of:

| Request                                                              | Decides                                                                                |
| -------------------------------------------------------------------- | -------------------------------------------------------------------------------------- |
| `{ op: 'create', row, views, optional? }`                            | a new row                                                                              |
| `{ op: '<update>', key, patch, views, optional? }`                   | a named update, with the columns its groups hold                                       |
| `{ op: 'delete', key }`                                              | a delete; it returns no row, so it takes no `views`                                    |
| `{ op: 'upsert', row, onConflict: { op, patch }, views, optional? }` | a create when the key is free, else the named update; only with `upsert` in the policy |

`views` lists the views of the written row to return, each of which must allow it, and may be empty. It returns one of:

| `outcome`   | Fields              | When                                                                                                   |
| ----------- | ------------------- | ------------------------------------------------------------------------------------------------------ |
| `approved`  | `approval`          | every check allowed it                                                                                 |
| `not-found` |                     | the key has no row, or the target view denies the row                                                  |
| `forbidden` | `verdicts`          | a check denied it; every check runs, so each one that denied is listed as a `WriteVerdict`             |
| `invalid`   | `column`, `message` | a value can't be written: a missing column, a column the op doesn't hold, or a value of the wrong type |

A `WriteVerdict` is a verdict with `op` and `check` (`target`, `group:content`, `reference:folderId`, `after:envelope` ...) in place of `view`. A mistake in the call itself (an unknown op, a field the op doesn't take) throws `LamassuUsageError`. See [Writes and appliers](/packages/lamassu/guides/writes).

## `gate.authorizeMany(resource, request)`

Decides one op over many rows: `{ op: 'create', rows, views, optional?, mode }`, `{ op: '<update>', keys, patch, views, optional?, mode }` or `{ op: 'delete', keys, mode }`. There is no upsert of many. `mode` is required:

| `mode`             | Returns                                                                                                                    |
| ------------------ | -------------------------------------------------------------------------------------------------------------------------- |
| `'all-or-nothing'` | `not-found` when any key has no row it can target, else `forbidden` with every denied check, else an approval of every row |
| `'permitted-only'` | an approval of the rows allowed, possibly none, with `deniedCount`, the rows not found or forbidden                        |

An `approved` result also has `deniedCount`, and an `invalid` one `index`, the row at fault in `rows`, or `null` for the patch. A key given twice throws `LamassuUsageError`.

## `gate.apply(approval, applier)`

Spends the gate, then calls your applier once with the rows the gate decided on, and checks what it returns. Only the gate that made an approval applies it, once.

```text
ApplierInput = { kind: 'create', resource, op, rows: [{ key, row }] }
             | { kind: 'update', resource, op, rows: [{ key, set, before }] }
             | { kind: 'delete', resource, op, rows: [{ key, before }] }
```

`row` and `before` hold every column; `set` holds only the columns the update changes, and may be empty. The applier returns a list with, per entry, the row as written (for a delete, as it was), or `null` for a row it found changed or gone (or a create's key taken). `apply` returns `{ outcome: 'ok', after }`, with the rows asked for in `views` (`null` without views, and for a delete; a list for `authorizeMany`), or `{ outcome: 'conflict' }` when the applier returned a `null`. A row that comes back different from the one approved, or a list of another length, throws `LamassuApplyError`. An error the applier throws fails `apply` unchanged, and the gate is spent either way.

## `gate.unsafeRawWrite(resource, { reason }, write)`

Spends the gate, writes a `raw-write` entry to the audit sink, then calls `write()` and returns its result. For a write no approval covers, such as a migration or a backfill. If the sink rejects, the write isn't run.

## Principals

| `principal`                                          | Subject | Rules in play per view                                                               |
| ---------------------------------------------------- | ------- | ------------------------------------------------------------------------------------ |
| `{ kind: 'user', id }`                               | `id`    | the view's allow rules                                                               |
| `{ kind: 'delegated', user, agent, scope }`          | `user`  | the user's allow rules, for views in `scope` only                                    |
| `{ kind: 'service', name, about, scope }`            | `about` | the view's boundary rules (none: nothing allowed); in a write, the allow rules       |
| `{ kind: 'unbounded-service', name, reason, scope }` | `null`  | none: every view in `scope` is allowed unless a deny rule holds; audited at creation |

Deny rules apply to everyone. `scope` lists view ids (`document.envelope`) and write op ids (`document.create`, `document.delete`, `document.<op>`); a view outside it is denied, and unknown at a delegation hop. `name`, `agent` and `reason` are non-blank. A principal has exactly the fields of its kind: any other is a `LamassuUsageError`. See [Principals and services](/packages/lamassu/guides/principals).

## Verdicts

| Field                     | Type                             | Description                                                                                                                                                                                                                                                                                                                   |
| ------------------------- | -------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `resource`, `key`, `view` |                                  | The row and view decided.                                                                                                                                                                                                                                                                                                     |
| `decision`                | `'allow' \| 'deny' \| 'recheck'` | `recheck` only from copies.                                                                                                                                                                                                                                                                                                   |
| `decidedBy`               | `DecidedBy`                      | `{ kind: 'allow' \| 'deny' \| 'boundary', rule }`, or `{ kind }` of `no-allow` (no rule in play held), `outside-scope`, `unbounded-service`, `needs-fresh-row` (copies) or `not-found` (`fromKeys` in `require` mode).                                                                                                        |
| `definite`                | `boolean`                        | Whether the decision rests on no unknown. Always true for an allow.                                                                                                                                                                                                                                                           |
| `tier`                    | `number`                         | The tier it was decided in: 0 before any fact was loaded.                                                                                                                                                                                                                                                                     |
| `rules`                   | `RuleOutcome[]`                  | Every deny rule, then every rule in play, in declaration order, each `{ kind, rule, outcome }`. `outcome` is `allow`, `deny`, `no`, `not-evaluated`, `needs-fresh-row`, `outside-scope`, or `unknown` with `causes` (`null`, `missing-source`, `outside-scope`) and, when the rule read facts with no source, `missingFacts`. |
| `reasons`                 | `string[]`                       | Codes safe to show the user: the deciding deny rule's `reason`, or for `no-allow` the reasons of the rules in play. Empty when allowed.                                                                                                                                                                                       |

## Audit entries

Every entry has `principal` and `now`.

| `kind`                | Also has                     | Written                                                                                    |
| --------------------- | ---------------------------- | ------------------------------------------------------------------------------------------ |
| `unbounded-service`   | `reason`                     | when a gate is created for an unbounded service                                            |
| `bypass`              | `resource`, `keys`, `reason` | before `unsafeBypass` returns its rows                                                     |
| `unchecked-aggregate` | `resource`, `reason`         | before `unsafeUncheckedAggregate` runs                                                     |
| `raw-write`           | `resource`, `reason`         | before `unsafeRawWrite` runs, after the gate is spent                                      |
| `code-rule`           | `resource`, `rule`, `keys`   | once per call and code rule it ran, after the call's evaluation, also when the call failed |

An approved write writes no entry. See [Why a write was allowed](/packages/lamassu/guides/why-a-write-was-allowed).

## Candidate fetchers

`CandidateFetcher<Types, resource, Row, Order>` is `(request) => rows | { keys }`, or a promise of either. `request` is `{ after, limit, scope, order }`: return at most `limit` candidates that come strictly after the position `after` (from the start for `null`), in `order` and then by key, or in an order of your own when `order` is `[]`. Return `{ keys }`, positions only, for a query the gate has no say over; the gate loads those rows through `load`. A fetcher that returns more than `limit`, or a key again at a position it had before in the walk, fails the call with `LamassuLoaderError`; a key it returned before at another position (a row whose order values changed between fetches) is skipped. A row it returns that isn't valid is a `LamassuRowError`.

`CursorSeal<Position>` is `{ seal(position): string, open(cursor: string): unknown }`, two functions of yours that seal a position with your own secret and open it again.

## Other exports

| Export                                                                                               | What it does                                                                                                                                                |
| ---------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `defineSchema(schema)`, `buildPolicy(schema, rules)`                                                 | Write a typed policy. See [Policy language](/packages/lamassu/reference/policy-language).                                                                   |
| `definePolicy(document, { code })`                                                                   | Checks and compiles a policy document read from a file, typed loosely.                                                                                      |
| `describePolicy(policy)`                                                                             | Tiers, each rule's tier, copy-safety and scope exactness, required sources and delegations.                                                                 |
| `closeScope(policy, ids)`                                                                            | The view and op ids listed, then every view they reach through `visible`, each once, for a scope that grants them in full. A scope is never closed for you. |
| `unchecked(rows)`                                                                                    | Marks rows from the datastore as `Unchecked`, which has no fields to read: only the gate's calls take them. It changes only the type.                       |
| `SPEC_VERSION`                                                                                       | `'0.3'`, the specification this package implements.                                                                                                         |
| `TypesOfPolicy<typeof policy>`                                                                       | The policy's types, for `Gate<Types>`, `Sources<Types>`, loaders and fetchers written apart from `createGate`.                                              |
| `ResourceLoader`, `RowFactLoader`, `ViewerFactLoader`, `CandidateFetcher`, `CursorSeal`, `Applier`   | Types of the functions you write. `RowFactAnswer` is one answer of a `RowFactLoader`.                                                                       |
| `Verdict`, `WriteVerdict`, `AuditEntry`, `Principal`, `Scope`, `Approval`, `ApplierInput`, `Applied` | Types of what a gate takes and returns.                                                                                                                     |
| `Policy`                                                                                             | A type only: a policy comes from `buildPolicy` or `definePolicy`, and `policy.document` is its plain data, frozen.                                          |

`lamassu/testing` exports the test kit (`checkCandidates`, `checkExactCount`, `checkRelation`, `compareWithReference`, `checkImplies`, `checkBoundaryCoversAllow`, `accessReport`, `memorySources` and `LamassuCheckError`), and `lamassu/testing/arbitrary` exports `arbitraryPrincipal`, which needs the optional peer `fast-check`. See [Testing policies](/packages/lamassu/guides/testing). `lamassu/postgres` is the [Postgres translator](/packages/lamassu/reference/postgres).
