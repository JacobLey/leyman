<div style="text-align:center">

# lamassu

A typed authorization gate that checks every row before your app sees it, with rules as data, batched fact loading and verdicts that explain themselves.

[![npm package](https://badge.fury.io/js/lamassu.svg)](https://www.npmjs.com/package/lamassu)
[![License](https://img.shields.io/npm/l/lamassu.svg)](https://github.com/JacobLey/leyman/blob/main/tools/lamassu/ts/LICENSE)

</div>

Most apps check permissions in the handler: load the document, then ask whether this user may see it. Every new endpoint, export or background job has to remember to ask, and the one that forgets leaks. Rules written as code are also opaque: nothing can list which facts they read, batch the lookups for a page of rows, or say why a row was hidden.

Ideally every row would pass one gate on its way out, the rules would be data a tool can read, and a page of fifty rows would cost a handful of batched lookups rather than fifty.

`lamassu` is that gate. A policy names resources, their columns, the **views** (sets of columns) a caller can ask for, and each view's allow and deny rules, written in a small closed language. A gate is created per request for one principal, and every row goes through it: `filter` drops what the principal may not see, `require` throws, `read` loads by key, and `explain` says why.

- Rules are plain data with a published JSON Schema, written with a typed builder or imported from a file. Both make the same policy.
- Facts are loaded in a fixed order of tiers, batched across rows, and only for rows whose pending rules still need them. A rule decided by a column never waits on a lookup.
- Deny rules always win, whatever their order. A gate refuses to start without a source for any fact a deny rule reads, and an unanswered key fails closed.
- Principals cover users, agents acting for a user within a scope, services acting about a user, and audited services with no user.
- Verdicts name the deciding rule, the tier, and a reason code safe to show the user.
- Writes are decided before they happen, on exactly the columns they change, then applied through your own client or ORM, with what it wrote checked against what was approved.

It follows a language-neutral [specification](https://github.com/JacobLey/leyman/blob/main/tools/lamassu/ts/SPEC.md), version 0.3 (exported as `SPEC_VERSION`), with shared test vectors.

Don't use it for rules that need unbounded recursion or a graph search: hierarchies are facts your loaders compute.

Guides and the full reference are on the [docs site](https://jacobley.github.io/leyman/packages/lamassu/). For the problem in detail, each design decision and its reason, the leaks it can't close, and how it compares to other approaches, see [WHY-LAMASSU.md](https://github.com/JacobLey/leyman/blob/main/tools/lamassu/ts/WHY-LAMASSU.md).

## Contents

- [Install](#install)
- [Example](#example)
- [Usage](#usage)
  - [Writing rules](#writing-rules)
  - [Sources](#sources)
  - [Scopes](#scopes)
  - [Pages and counts](#pages-and-counts)
  - [Unchecked rows and raw queries](#unchecked-rows-and-raw-queries)
  - [Postgres](#postgres)
  - [Writes](#writes)
  - [Test kit](#test-kit)
  - [Principals](#principals)
  - [Verdicts](#verdicts)
  - [Copies](#copies)
  - [Importing a policy](#importing-a-policy)
- [API](#api)

## Install

```sh
npm i lamassu
```

ESM only, for Node.js 22.12 or later, with no dependencies.

The package ships a skill for coding agents, `skills/lamassu/SKILL.md`: which gate call takes rows from where, what a loader, fetcher and applier must get right, and how tests hold a data layer to the policy. pnpm (12.11 or later) links it into your agent's skills once you approve it: `pnpm approve`, or `lamassu: { skills: true }` under `permissions` in `pnpm-workspace.yaml`.

## Example

```ts
import { buildPolicy, createGate, defineSchema } from 'lamassu';

const schema = defineSchema({
    subject: 'string',
    facts: { memberWorkspaces: 'set<string>', suspended: 'boolean' },
    resources: {
        document: {
            key: 'id',
            columns: { id: 'string', workspaceId: 'string', title: 'string', body: 'string', createdBy: 'string' },
            immutable: ['workspaceId', 'createdBy'],
            facts: { legalHold: { key: 'id', type: 'boolean' } },
            views: { envelope: ['id', 'title'], body: ['id', 'body'] },
        },
    },
});

const policy = buildPolicy(schema, {
    document: $ => ({
        views: {
            envelope: {
                allow: [
                    $.rule('author', $.eq($.col('createdBy'), $.subject())),
                    $.rule('member', $.in($.col('workspaceId'), $.fact('memberWorkspaces'))),
                ],
                deny: [$.rule('suspended', $.is($.fact('suspended')), { reason: 'suspended' })],
            },
            body: {
                allow: [$.rule('envelope', $.visible('document.envelope', ['id']))],
                deny: [$.rule('legalHold', $.is($.fact('legalHold')), { reason: 'legal-hold' })],
            },
        },
    }),
});

const auditLog: unknown[] = [];
const gate = createGate(policy, {
    principal: { kind: 'user', id: 'ada' },
    now: Date.now(),
    audit: entry => {
        auditLog.push(entry);
    },
    sources: {
        facts: {
            memberWorkspaces: () => ['w1'],
            suspended: () => false,
        },
        resources: {
            document: { facts: { legalHold: keys => keys.map(key => ({ key, value: false })) } },
        },
    },
});

const rows = [
    { id: 'd1', workspaceId: 'w1', title: 'Roadmap', body: 'Ship it', createdBy: 'bob' },
    { id: 'd2', workspaceId: 'w2', title: 'Minutes', body: 'Quiet', createdBy: 'cy' },
];
const { visible } = await gate.filter('document', rows, { views: ['envelope'], optional: ['body'] });
// [{ id: 'd1', title: 'Roadmap', views: { body: { granted: true, value: { id: 'd1', body: 'Ship it' } } } }]
```

Leaving out `suspended` or `legalHold` from `sources` is a compile error, since deny rules read them.

## Usage

### Writing rules

`defineSchema` declares the subject's type, the viewer facts (facts about the request, such as the workspaces the subject belongs to), and each resource: its key, typed columns, immutable columns, row facts (keyed by some of its columns) and views. `buildPolicy` takes a function per resource that receives a kit, `$`, and returns each view's `allow`, `deny` and `boundary` rules (boundary rules stand in for allow rules when a service acts about a subject; a view without them allows such a service nothing). Every name is checked as you type, and so is every key: a misspelt `denies` is a compile error, and from untyped code a `LamassuPolicyError` that names the key you probably meant, never a rule left out.

| Kit                                      | Reads or tests                                                        |
| ---------------------------------------- | --------------------------------------------------------------------- |
| `$.col(column)`                          | a column of the row                                                   |
| `$.fact(name)`, `$.field(name, field)`   | a viewer or row fact, or a field of a record fact                     |
| `$.now()`, `$.subject()`                 | the gate's `now` (epoch milliseconds) and the subject                 |
| `$.eq`, `$.ne`                           | two values of one type (or a value and a literal)                     |
| `$.lt`, `$.le`, `$.gt`, `$.ge`           | integers or timestamps                                                |
| `$.in(value, set)`, `$.intersects(a, b)` | membership, and sets sharing an element                               |
| `$.isNull(value)`, `$.is(boolean)`       | a nullable value is null; a boolean is true                           |
| `$.and`, `$.or`, `$.not`, `$.constant`   | combine conditions                                                    |
| `$.visible('resource.view', [via])`      | the principal may see that view of the row the `via` columns point to |
| `$.unsafeCode(name, declaration, fn)`    | a condition written as code (see below)                               |
| `$.rule(name, condition, { reason? })`   | a rule; `reason` is a code safe to show the user                      |
| `$.after(column)`                        | a column as an update leaves it, in the write rules that see a change |

A row is allowed a view when some allow rule holds and no deny rule does; deny rules win whatever their order. A view with no allow rules allows nothing.

Conditions follow SQL's three-valued logic. A comparison with null is unknown, `isNull` is the only test for null, and `not` of unknown is unknown. An unknown always resolves against access: an unknown allow rule doesn't hold, and an unknown deny rule does. So a null, a missing source or a narrower scope can only hide rows, never reveal them. Test `isNull` first where null should simply mean "no": `$.and($.not($.isNull($.fact('share'))), ...)`.

`$.unsafeCode` is the escape hatch for what the language can't say. It declares the columns and facts it reads, gets them typed, and must return a boolean synchronously. Nothing can read inside it, so it is never safe on a stale copy, and each call that runs it is reported to the audit sink. An error it throws fails the call as it is.

### Sources

Facts and rows come from your loaders, given to `createGate` as `sources`. A viewer fact loader returns the value; a row fact loader gets a batch of keys and returns a `{ key, value }` for each, in any order, so an answer always says which key it is for; a resource's `load` gets keys and returns each row or `null`, in order. Every loader gets `{ subject, now }`.

The gate loads facts in a fixed order of tiers: viewer facts, then row facts, then delegations, and within each, what only allow rules read before what a deny rule reads, so a row nothing could allow is dropped before any deny lookup. At each tier it loads a fact, in one batch, for the rows whose pending rules still need it, so a row decided by its columns never causes a lookup. `null` is an answer; a loader that leaves a key unanswered, answers one twice or one it wasn't asked for, or answers with a value of the wrong type, throws `LamassuLoaderError` rather than guessing. An error your loader throws fails the call as it is, unwrapped. A load that failed stays failed for the gate's lifetime, so a later call needing the same key fails too rather than asking again. What loaded is kept as long too, so a gate's memory grows with every key it is asked about: a job that walks a whole table makes a gate per chunk, not one for the walk. `scope`, and the `page` and counts built on it, ask for every viewer fact they read, in the policy's order, even after one fails, and then fail with the error of the first failing fact in that order. `createGate`'s `loadConcurrency` sets how many of those loads one call may have in flight at once: the default, 1, suits loaders bound to one connection, such as a transaction, which runs one query at a time, while loaders backed by a pool may raise it to at most the pool's size, which helps when each round trip is slow.

Every fact a deny rule reads must have a source, which the types enforce and `createGate` checks. It also refuses a source for a fact or resource the policy doesn't declare, which is most likely a misspelled name. An allow rule whose facts have no source is unknown, so it can't hold, and its verdict outcome says `missing-source`.

### Scopes

Checking rows one by one is fine for the rows a page shows, but listing a page means asking the database for rows the principal may see, and counting them means asking it for all of them. For that the policy has to become a query: the same decision, written as a `WHERE` clause, so the database returns only what the gate would allow.

A rule can only become a query if everything it reads is in the database. Columns are, and so is a row fact once you say which table it comes from. Declare `relation: 'key'` on a row fact that is read from a table matched on its key columns, or `relation: 'keyAndSubject'` for one matched on the subject too (a share to the user). Such a fact is a set (the elements of the matching rows), a nullable record (the one matching row) or a boolean (whether one matches), and a key that can match no row, with a null column or no subject, has its empty value without a call to the loader. Your loader must answer the way the table would.

`gate.scope(resource, { views })` derives that filter as plain data: branches (one per allow rule, so each can be queried on its own) and a filter they share, with three-valued meaning that matches SQL's. It is always a superset of what the gate allows. Where a rule can't be written as a filter (a code rule, a row fact with no relation, a delegation under a `not`) the scope is widened there to true and says where, and `exact` is false; hand what such a query returns to `filter`. `describePolicy` reports, for each rule and view, whether its scope is exact.

### Pages and counts

`gate.page(resource, { views, fetch, cursor, limit, maxFetches })` lists rows a page at a time. Your `fetch` gets `{ after, limit, scope, order }` and returns at most `limit` candidate rows that come after the key `after` in an order of its own (the gate doesn't check the order, only that the walk advances); it can run a translator's query for the scope, a query of your own, or ignore the scope. A fetcher whose query the gate has no say over, like a join, returns `{ keys }` instead, and the gate loads those rows through your `load`, as `fromKeys` does. The gate decides each candidate, so a fetcher that returns too much is slow, never leaky. A page fetches `batchSize` candidates at a time (`limit` by default) until it has `limit` visible rows, the candidates run out, or it has fetched `maxFetches` times. There is no time budget: how much a page may cost is your call, and a page can come back short, or empty, with a `nextCursor` to go on from. A fetcher that returns a key again at a position it had before in the walk (the key it was asked to come after included) hasn't advanced, and fails the call with `LamassuLoaderError` rather than counting a row twice. In an ordered page a row updated between two fetches can come again at a new position; it was already decided where it first came, so it is skipped there, not counted or returned again, and the walk goes on from its new position.

Most lists have an order of their own, newest first or by title. Pass `order: [{ column: 'createdAt', direction: 'desc' }]` and the fetcher is asked for rows in that order, then by key ascending, so no two rows tie. A position then replaces the key: `after` and `nextCursor` hold the key and the order's columns, so the next page starts right after the last row looked at even when that row has since been deleted or moved, with no lookup of it. A nullable column says where its nulls go, `nulls: 'first'` or `'last'` (required for one, refused for a column that is never null). An order column must be a key column or a column of a view the page requires: ordering by a column the caller can't read would show its values through the order of the rows it can, so anything else fails with `LamassuUsageError`, and the types allow only those. A `{ keys }` fetcher hands back the order columns with each key, and the gate takes a candidate's position from them rather than from the row it loads. `countVisible` takes no order.

`nextCursor` names the last candidate looked at, which may be a row the principal can't see, and comes back from a client as the next `after`. So every walk says how its cursors cross, with a required `cursor` option: `{ seal, open }`, two functions of yours that seal a key into a string with your own secret (an authenticated cipher such as AES-GCM) and open it again, or `'unsafePlain'` for plain positions, only where the caller is your own code. A plain cursor of an ordered page shows the last candidate's order values, from a row the caller may not see, to whoever holds it. With a seal, `nextCursor` and `after` are strings. A cursor `open` throws on, or that opens to something other than a position of the resource with values of its types, fails the call with `LamassuUsageError` before anything is fetched; the gate holds no secret of its own.

A cursor belongs to the listing that made it: the same resource, order and fetcher. The gate checks a cursor's columns and types, not where it came from, so a cursor from a newest-first page handed to an oldest-first page of the same columns is accepted and continues from the wrong place. Every row is still gated, so nothing leaks, but the page is wrong. Where clients choose the order, bind the seal to the listing, such as by sealing with the order as an AES-GCM cipher's associated data, so a cursor from another listing fails to open:

<!-- twoslash
// AES-GCM under a secret only the server holds, from your crypto library: opening fails when the associated data differs
declare const encrypt: (plain: string, associated: string) => Promise<string>;
declare const decrypt: (sealed: string, associated: string) => Promise<string>;
-->
```ts
import type { CursorSeal } from 'lamassu';

const cursorFor = (listing: string): CursorSeal => ({
    seal: async position => encrypt(JSON.stringify(position), listing),
    open: async sealed => JSON.parse(await decrypt(sealed, listing)) as unknown,
});

const newestFirst = cursorFor('documents by createdAt desc');
```

`gate.countVisible(resource, { views, fetch, cursor, batchSize, maxFetches })` counts the same way. `gate.countExact(resource, { views, count })` hands an exact scope to your `count` (a translator's `count` query) and returns its answer without gating any row; it throws `LamassuUsageError` unless `describePolicy` reports each view's scope exact for the principal's kind, so whether an endpoint can count never depends on who is asking. `gate.unsafeUncheckedAggregate(resource, { reason }, run)` is for a fixed query the gate can't check row by row, such as a total across everyone: it reports the reason to the audit sink, then runs it.

### Unchecked rows and raw queries

A row from the datastore isn't safe to use until the gate has checked it. Mark what your data module returns with `unchecked(rows)`, which changes only the type: an `Unchecked<Row>` has no fields to read, and the gate's calls take it as they take a plain row. A data module that returns only unchecked rows, and keeps its database client to itself, leaves the gate the one way to read them. A lint rule holds that line: in your ESLint config, forbid importing the client anywhere but the data module (here `src/data/`, with `pg` as the client).

```js
export default [
    {
        files: ['src/**/*.ts'],
        ignores: ['src/data/**'],
        rules: {
            'no-restricted-imports': [
                'error',
                {
                    paths: [
                        {
                            name: 'pg',
                            message: 'Query through src/data, which returns rows only the gate reads.',
                        },
                    ],
                },
            ],
        },
    },
];
```

A raw query, or an ORM's, needs one more step. A join can hand back one row's key with another row's columns, and the gate would check the first row and return the second's data. `gate.fromKeys(resource, keys, { views, mode })` reads only the key of each row such a query returned, loads the rows by key through your `load`, and gates those. `mode` is required, since whether a denied row is dropped or fails the request is a choice no default should make: `'filter'` returns the visible rows and how many were denied, a key with no row counting as denied, as `filter` does; `'require'` returns every row, as `require` does, or throws `LamassuDeniedError`, where a key with no row has a verdict decided by `not-found`.

`gate.read(resource, key, { views })` loads one row by key and gates it, a row that doesn't exist and one that is denied both coming back `{ found: false }`. It loads one key at a time: for many keys, `fromKeys` loads them in one batch.

Which call takes rows from where:

| Rows                                                                      | Call                   | Why                                                                          |
| ------------------------------------------------------------------------- | ---------------------- | ---------------------------------------------------------------------------- |
| selected from the resource's own table, every column as stored            | `filter` or `require`  | the gate decides on the columns it is handed                                 |
| from a join, a raw query or an ORM's, where a column may be another row's | `fromKeys`             | only the key is read; the row is loaded through `load`                       |
| a page or count whose query is a join                                     | a fetcher's `{ keys }` | the same, inside `page` and `countVisible`                                   |
| a copy that may be stale: a cache, a search index                         | `fromCopies`           | decides only what a stale copy can't get wrong; the rest come back `recheck` |
| one row by key                                                            | `read`                 | loads and gates it, telling a missing row from a denied one to no one        |

`ResourceLoader`, `RowFactLoader`, `ViewerFactLoader` and `CandidateFetcher` type each function from the policy's types (`TypesOfPolicy<typeof policy>`), for a data module written apart from `createGate`.

### Postgres

`lamassu/postgres` writes a scope as parameterized SQL, for any client or ORM that can run a raw query. It has no dependencies and never touches a connection: it returns `{ text, values, strings }`, the SQL with `$n` placeholders, their values, and the SQL around the placeholders for a query builder that numbers its own parameters (a name may hold a `$`, so `text` can't be split on `$n`). Bind each resource to its table, and each relational fact to the table it is read from:

```ts
import { buildPolicy, createGate, type CursorSeal, defineSchema, unchecked } from 'lamassu';
import { createPostgresTranslator } from 'lamassu/postgres';

interface Document {
    id: string;
    folderId: string;
    title: string;
}
declare const query: (text: string, values: readonly unknown[]) => Promise<Document[]>;
// The documents among `ids` shared with a user
declare const sharedWith: (subject: string | number | null, ids: readonly string[]) => Promise<ReadonlySet<string>>;
// Seals cursors with your own secret (see Pages and counts)
declare const cursor: CursorSeal<{ readonly id: string; readonly title: string }>;

const schema = defineSchema({
    subject: 'string',
    facts: {},
    resources: {
        document: {
            key: 'id',
            columns: { id: 'string', folderId: 'string', title: 'string' },
            immutable: [],
            facts: { shared: { key: 'id', type: 'boolean', relation: 'keyAndSubject' } },
            views: { envelope: ['id', 'title'] },
        },
    },
});
const policy = buildPolicy(schema, {
    document: $ => ({ views: { envelope: { allow: [$.rule('shared', $.is($.fact('shared')))] } } }),
});

const translator = createPostgresTranslator(policy, {
    document: {
        table: 'documents',
        columns: { folderId: 'folder_id' },
        facts: { shared: { table: 'shares', key: { id: 'document_id' }, subject: 'user_id' } },
    },
});

const gate = createGate(policy, {
    principal: { kind: 'user', id: 'ada' },
    now: Date.now(),
    audit: () => {},
    sources: {
        facts: {},
        resources: {
            document: {
                facts: {
                    shared: async (keys, { subject }) => {
                        const shared = await sharedWith(subject, keys.map(key => key.id));
                        return keys.map(key => ({ key, value: shared.has(key.id) }));
                    },
                },
            },
        },
    },
});

const { visible, nextCursor } = await gate.page('document', {
    views: ['envelope'],
    order: [{ column: 'title', direction: 'asc' }],
    cursor,
    limit: 50,
    maxFetches: 2,
    fetch: async ({ after, limit, scope, order }) => {
        const page = translator.page(scope, { after, limit, order });
        return unchecked(await query(page.text, page.values));
    },
});
```

`where(scope)` is the filter alone, for a query of your own; `page` reads candidate rows in the page's order and then by key (by key alone without one), after the position of the last row of the page before, with one `SELECT` per allow rule merged by `UNION`, each ordered and limited, so each can use its own index; `count` counts them. A page's `ORDER BY` always says `NULLS FIRST` or `NULLS LAST` for a nullable column, and starts after a position with a row comparison, `(a, id) > ($1, $2)`, when every column goes one way and none is nullable, and column by column otherwise. An index on the order's columns and then the key serves it. A column not listed has its own name. Placeholders carry no casts: Postgres infers each from the column it is compared with. The SQL means what the scope means, `NULL`s included, so an exact scope selects exactly what the gate allows; still hand what it returns to the gate (as `page` does), which also checks the widened rules and picks the views.

A set of values, such as the workspaces a user belongs to, is always one array parameter (`x = ANY($1)`), so the statement text doesn't change with the set's size. `where`'s `shape` option is about something else: a test against a subquery that doesn't read the outer row, as a delegation or a relational fact makes. `'in'`, the default, writes `x IN (SELECT ...)`, which Postgres can plan as a semi-join: the better choice when the subquery returns many rows. `'any'` writes `x = ANY(ARRAY(SELECT ...))`, which runs the subquery once into an array and then looks `x` up by its index: the better choice when the subquery returns a few rows and the table is large. Both select the same rows; check the plan on your data.

That holds on two assumptions the gate can't check. Strings compare by code unit, as the gate compares them: a column of `char(n)` (which ignores trailing spaces), `citext`, or a nondeterministic collation matches rows the gate doesn't, so keep compared columns `text` or `varchar` with a deterministic collation. The same goes for any column whose type compares values the gate holds as different strings: a `uuid` matches `'A0EE…'` and `'a0ee…'` alike, a `numeric` `'1.0'` and `'1'`, and an enum compares by declaration order, not code unit, under `<`. Hand the gate such values as the database writes them back (a `uuid` lower case), or compare them only with `eq` on values that came from the database. And a table behind a record or boolean fact holds at most one row per key (and subject): give it a unique constraint. `checkRelation` flags such duplicates in the rows a test seeds.

A `timestamp` is epoch milliseconds, so a column of them can be a `bigint`. A `timestamptz` column holds microseconds, and the gate reads one (as `pg` parses it into a `Date`) as the floor of its milliseconds; bind it as `{ column: 'expires_at', as: 'timestamptz' }`, in a resource's `columns` or a record fact's `fields`, and the translator compares it as that floor. It rewrites the other side of each comparison, never the column: `expires_at > $1` becomes `expires_at >= to_timestamp($1 / 1000.0)` with the value plus one sent as `$1`, so an index on `expires_at` still serves. A key column can't be bound so, since keys are matched with `=`. A page ordered by such a column orders by its millisecond, `date_trunc('milliseconds', created_at, 'UTC')`, since a position holds milliseconds and rows within one would otherwise come in another order than their positions; index that expression for it, such as `CREATE INDEX ON documents (date_trunc('milliseconds', created_at, 'UTC') DESC, id)` for newest first.

### Values from a database

The specification's values are JSON: an `integer` is a safe integer and a `timestamp` is epoch milliseconds. This package also takes the two encodings drivers and ORMs return for them, so rows can go to the gate as they come back:

- a `bigint` for an `integer` or a `timestamp` (and in a `set<integer>`), when it is a safe integer: one beyond `Number.MAX_SAFE_INTEGER` fails the call, as a `LamassuRowError` in a row or a `LamassuLoaderError` from a loader, rather than losing precision;
- a valid `Date` for a `timestamp`: an invalid one fails the same way. A database time finer than milliseconds is the floor of its milliseconds, which is what `pg` parses a `timestamptz` into.

Rules decide on the number. Rows come back as they were handed in, from the gate's copy, so a row of `bigint` ids returns `bigint` ids, and `filter`, `require`, `fromCopies`, `unsafeBypass` and `page` type them that way (`page` by its fetcher's row type: `CandidateFetcher<Types, 'document', DocumentRow>`). Rows a resource's `load` returns are typed as any encoding the gate takes. Keys and positions are the exception: the keys a loader gets, a fetcher's `after` and `nextCursor` hold the numbers, so a cursor is plain JSON.

A string must be well-formed Unicode, as every database's text is: one holding a lone surrogate (half of a UTF-16 pair, which has no UTF-8 encoding) is refused like a value of the wrong type, in a policy, a row or the subject, since another language would read it as another string.

What still needs mapping before the gate sees it:

| Source  | Returns                                                                 | For the gate                                                                                                                                    |
| ------- | ----------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------- |
| `pg`    | `int8` (`bigint`) and `numeric` as strings, `int8[]` as strings         | parse `int8` with `types.setTypeParser(20, BigInt)`, and `int8[]` (1016) with an array parser, such as `postgres-array`'s `parse(text, BigInt)` |
| `pg`    | `Infinity` for a `timestamptz` of `'infinity'`                          | no timestamp, so it is refused: store null for no end, in a `timestamp?` column                                                                 |
| `pg`    | `date` as a `Date` at local midnight                                    | a `date` is no timestamp: read it as text, or declare a `bigint` column                                                                         |
| Prisma  | `Decimal` for `Decimal` columns                                         | map to a number, or keep it out of the policy's columns                                                                                         |
| Drizzle | `bigint({ mode: 'number' \| 'bigint' })`, `timestamp({ mode: 'date' })` | as they are; `mode: 'string'` needs parsing                                                                                                     |

### Writes

A read can be checked after the query, since the gate sees every row before the app does. A write has to be checked before it happens, and on what it will actually do: which columns change, to what, and whether the writer can still see the row afterwards. A resource's rules may return `writes` next to `views`, written with the same kit:

<!-- twoslash
import type { Applier, Gate, TypesOfPolicy } from 'lamassu';
type Types = TypesOfPolicy<typeof policy>;
declare const gate: Gate<Types>;
declare const applier: Applier<Types['resources']['document']['input']>;
-->
```ts
import { buildPolicy, defineSchema } from 'lamassu';

const schema = defineSchema({
    subject: 'string',
    facts: { memberWorkspaces: 'set<string>' },
    resources: {
        folder: {
            key: 'id',
            columns: { id: 'string', workspaceId: 'string' },
            immutable: ['workspaceId'],
            views: { envelope: ['id', 'workspaceId'] },
        },
        document: {
            key: 'id',
            columns: { id: 'string', folderId: 'string?', workspaceId: 'string', title: 'string', status: 'string', createdBy: 'string' },
            immutable: ['workspaceId', 'createdBy'],
            // Columns that point at another row: each needs reference rules
            foreignKeys: ['folderId'],
            views: { envelope: ['id', 'title', 'folderId', 'status'] },
        },
    },
});

const policy = buildPolicy(schema, {
    folder: $ => ({
        views: { envelope: { allow: [$.rule('member', $.in($.col('workspaceId'), $.fact('memberWorkspaces')))] } },
    }),
    document: $ => {
        const author = $.rule('author', $.eq($.col('createdBy'), $.subject()));
        const member = $.rule('member', $.in($.col('workspaceId'), $.fact('memberWorkspaces')));
        const seesFolder = $.rule('seesFolder', $.visible('folder.envelope', ['folderId']));
        return {
            views: { envelope: { allow: [author, member] } },
            writes: {
                // A row the writer can't see is one it can't write: not found
                target: 'envelope',
                // Filing a document in a folder needs that folder's envelope
                references: { folderId: { allow: [seesFolder] } },
                // Every column that isn't immutable is in exactly one group
                groups: {
                    content: {
                        columns: ['title'],
                        rules: { allow: [author, member], deny: [$.rule('blank', $.eq($.after('title'), ''))] },
                    },
                    // Leave is decided on the row as it is (the folder it leaves), enter on the row as it is left
                    filing: { columns: ['folderId'], leave: { allow: [seesFolder] }, enter: { allow: [author] } },
                    status: {
                        columns: ['status'],
                        transitions: [{ from: 'draft', to: 'published', rules: { allow: [author] } }],
                    },
                },
                create: { rules: { allow: [member] }, after: { keepsVisible: 'envelope' } },
                update: { allow: [author, member] },
                delete: { allow: [author] },
                ops: {
                    edit: { groups: ['content'], after: { keepsVisible: 'envelope' } },
                    publish: { groups: ['status'], after: { keepsVisible: 'envelope' } },
                    move: { groups: ['filing'], after: { mayLoseVisibility: 'moved' } },
                },
            },
        };
    },
});

// Per request, on the request's gate: decide, then write
const decided = await gate.authorize('document', {
    op: 'edit',
    key: { id: 'd1' },
    patch: { title: 'Roadmap, v2' },
    views: ['envelope'],
});
if (decided.outcome === 'approved') {
    // 'ok' with the envelope as written, or 'conflict'
    const applied = await gate.apply(decided.approval, applier);
}
```

Columns are grouped by who may change them, and a group says how: plain rules (which may read the new value with `$.after`), a table of allowed transitions for one column, or `leave` and `enter` rules, read on the row before and after (moving out of one folder and into another). `create`, `update` and `delete` are the rules every write of that kind needs, and `ops` are the named updates a caller asks for, each changing only its groups. The types hold the shape: a column that is in no group or two, an op naming a group that doesn't exist, or a foreign key without reference rules is a compile error, and a patch can only hold its op's columns. An op id, `document.edit` or `document.create`, goes in a scope as a view does, so an agent only writes what its scope lists.

`gate.authorize(resource, request)` decides one write, and writes nothing. It returns `approved` with an approval, `not-found` for a row the writer can't see (so a refusal never confirms that a row exists), `forbidden` with a verdict for each check that denied it (`group:content`, `reference:folderId`, `after:envelope` and so on), or `invalid` for a value that can't be written. Every check runs, so `forbidden` lists everything wrong at once. A delete leaves no row to return, so its request takes no `views`, and one that has them is refused with `LamassuUsageError` rather than ignored. `authorizeMany` decides one op over many keys or new rows, with a required `mode`: `'all-or-nothing'`, or `'permitted-only'`, which approves what's allowed and counts the rest. A `service` principal writing about a user is held to that user's allow rules, not its boundary rules, within its own scope, so it writes nothing the user couldn't.

`gate.apply(approval, applier)` writes. The approval holds the exact rows the gate decided on, and your applier, which writes them with your client or ORM, gets each one: a new row, or for an update the columns to `set` and the row as it was `before`. It returns each row as written, or `null` for one it found changed. The gate doesn't trust it: a row that comes back different from what was approved throws `LamassuApplyError`, and a `null` is a `conflict`. An approval applies once, and only on its own gate, which is then spent: any later call on it throws, so the next step makes a new gate rather than deciding on facts the write may have changed.

The gate checks what your applier returns, not what it wrote, so three things are the applier's to get right:

- **A create only inserts.** The gate decides a create on the new row alone and never loads its key, so the key may already hold a row the writer can't see. Insert, and return `null` when the key is taken (`ON CONFLICT DO NOTHING`, or Prisma's `createManyAndReturn` with `skipDuplicates`: catching `create`'s unique violation doesn't work inside a transaction, since in Postgres the failed statement aborts it); an upsert (`ON CONFLICT DO UPDATE`, Prisma's `upsert`, a document store's `save`) would overwrite that row with only the create rules checked.
- **`set` may be empty.** A patch of the values the row already holds is approved with nothing to set. Write nothing (an ORM may refuse an empty update) and return the row as it is, or `null` if it's no longer as `before`.
- **Roll back on `conflict`.** A `null` comes after the rows before it are written, so a `conflict` from an all-or-nothing approval has written some of them. Run the applier in a transaction and roll it back when `apply` returns `conflict`. A retry needs a new gate (this one is spent) and a new transaction.

**The gap between check and write.** A check followed by a separate write lets the world change in between: the row is edited, the membership that allowed the write is revoked, a hold is placed. The approval closes part of it, since what's written is exactly what was checked, and an applier that writes only `WHERE` the row is still as `before` turns an edited row into a `conflict`. A revoked fact needs locks: run the write in a transaction, and make its gate there, from loaders that lock what they read (`FOR UPDATE` on the rows written, `FOR SHARE` on the rows of the facts that allow). A gate keeps every row and fact it loads, so one made before the transaction would decide on what it read unlocked. Then a revoke waits for the write, or the write waits for the revoke and decides without it. [The documents demo](https://github.com/JacobLey/leyman/tree/main/demos/lamassu-documents#writes) is that recipe on Postgres, with the race tests to show it holds.

**Raw SQL may choose the rows; only approved writes change them.** A query of any shape can pick which rows to write, "every draft older than a month", as long as it hands their keys to `authorizeMany`, which decides each one. For a write no approval can cover, such as a migration or backfill, `gate.unsafeRawWrite(resource, { reason }, run)` reports the reason to the audit sink, then runs it. To catch a write that skips both, a database trigger can refuse statements outside one; the demo has one. It catches forgetting, not malice: code with a connection can always write.

**Hand-offs.** An op says what the writer may see afterwards. `{ keepsVisible: view }` checks the row as the write leaves it, so nobody can make a row they can no longer see by accident. `{ mayLoseVisibility: reason }` allows it: moving a document to another team's folder, or archiving it, is meant to hand it away.

**Upserts.** `{ op: 'upsert', row, onConflict: { op, patch } }` is a create when the key is free and the named update when it isn't, each with its own rules, never both. The resource names the key column it is scoped by (`upsert: { scopedBy }`, a foreign key such as the org a row belongs to), and that reference is decided first, so a writer who may not write under that key learns nothing about whether the row exists. Postgres row-level security gets this wrong both ways: `INSERT ... ON CONFLICT DO UPDATE` checks the insert policy on the proposed row [even when the update path runs](https://www.postgresql.org/docs/current/sql-createpolicy.html), so someone who may only update can't upsert, and `ON CONFLICT DO NOTHING` against a row the writer can't see quietly does nothing, which says the row is there.

### Test kit

`lamassu/testing` checks the parts of a data layer the gate can't check for you. Each check is a plain async function that throws `LamassuCheckError`, listing every failure, so it runs under any test runner, and inside a fast-check property. It needs nothing installed: `fast-check` is an optional peer, for `lamassu/testing/arbitrary` alone.

| Check                      | Fails when                                                                                                                           |
| -------------------------- | ------------------------------------------------------------------------------------------------------------------------------------ |
| `checkCandidates`          | a candidate fetcher, fetched to its end, misses a row the gate allows, repeats one, or returns one an exact scope rules out          |
| `checkExactCount`          | `countExact`'s count differs from the rows the gate allows                                                                           |
| `checkRelation`            | a relational fact's loader answers other than what its relation's rows hold (a set's elements, the one record, whether a row exists) |
| `compareWithReference`     | the gate and a reference model you write apart from the policy decide a row and view differently                                     |
| `checkImplies`             | a row allowed one view (`body`) isn't allowed another (`envelope`)                                                                   |
| `checkBoundaryCoversAllow` | a service acting about a subject sees less than the subject does                                                                     |

`accessReport` writes who can see what as a Markdown table, a row per row and a column per principal: commit it, and every change of access shows in review. `memorySources(policy, world)` gives loaders over values in memory, with a log of every call. `arbitraryPrincipal(policy, subjects)`, from `lamassu/testing/arbitrary`, draws principals of every kind over the policy's views.

### Principals

| `principal`                                          | Rules                                                                               |
| ---------------------------------------------------- | ----------------------------------------------------------------------------------- |
| `{ kind: 'user', id }`                               | each view's allow rules                                                             |
| `{ kind: 'delegated', user, agent, scope }`          | the user's allow rules, only for views in `scope`                                   |
| `{ kind: 'service', name, about, scope }`            | each view's `boundary` rules about the subject `about`; in a write, its allow rules |
| `{ kind: 'unbounded-service', name, reason, scope }` | every view in `scope`, reported to the audit sink                                   |

Deny rules apply to everyone, and `scope` applies at every delegation hop, where a view outside it is unknown: an agent can never see more than the user it acts for, even through a deny rule or a `not`. So a scope that lists a view without the views it delegates to sees less than it names. `closeScope(policy, views)` returns the views listed and every view they reach through `visible`, for a scope that grants them in full; a scope is never closed for you, so it always says exactly what a principal reaches.

The `audit` sink may be async: each call awaits it, so a sink that rejects fails the call, and `unsafeBypass` returns its rows only once the entry is accepted. A gate may serve concurrent calls; a fact or row another call is already loading is awaited rather than loaded again.

### Verdicts

`explain` returns a verdict for every row and view: the decision, the deciding rule (or `no-allow`, `outside-scope`, `unbounded-service`), whether the decision rests on no unknown (`definite`), the tier it was decided in, every rule's outcome (an `unknown` one with its causes: `null`, `missing-source` or `outside-scope`), and the reasons to show. It makes the same decisions as `filter`. `require` throws `LamassuDeniedError` carrying the verdicts of the denied rows.

`visible('resource.view', via)` is true when that view of the row is allowed, false when it is definitely denied (or the row doesn't exist), and otherwise unknown, so a delegation decided on unknowns can't open a deny rule or a `not`.

### Copies

`fromCopies` checks rows from a copy that may be stale, like a cache or a search index, without loading them. Only rules that give the same answer on a stale copy run: those that read immutable columns and facts the gate loads fresh. Rows it can't decide, including those with an optional view it can't decide, come back as `recheck`, to read by key.

Every call asks for views the same way, `{ views, optional }`: `filter`, `require`, `read`, `explain` and `fromCopies`.

### Importing a policy

A policy is plain data, with a JSON Schema at `lamassu/policy.schema.json`. `policy.document` is that data, frozen, and `definePolicy(document, { code })` checks and compiles one read from a file. A policy defined this way is typed loosely (any resource, view or column), and is checked the same way at run time.

`definePolicy` takes the parsed value, so it can't see a key written twice in the same object: `JSON.parse` keeps the last one without a warning. The specification doesn't allow duplicate keys, so check text from a source you don't trust before parsing it.

## API

| Export                                                                                                                                                     | What it does                                                                                                                                                                                                                                 |
| ---------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `defineSchema(schema)`                                                                                                                                     | declares a schema                                                                                                                                                                                                                            |
| `buildPolicy(schema, rules)`                                                                                                                               | builds, checks and compiles a typed policy; throws `LamassuPolicyError` with a JSON pointer                                                                                                                                                  |
| `definePolicy(document, { code })`                                                                                                                         | checks and compiles a policy document read from a file, typed loosely                                                                                                                                                                        |
| `closeScope(policy, views)`                                                                                                                                | the views listed and every view they reach through `visible`, for a delegated or service principal's `scope`                                                                                                                                 |
| `describePolicy(policy)`                                                                                                                                   | tiers, each rule's tier, copy-safety and scope exactness, required sources and delegations                                                                                                                                                   |
| `createGate(policy, options)`                                                                                                                              | a gate for one request: `filter`, `require`, `read`, `explain`, `fromCopies`, `fromKeys`, `scope`, `page`, `countVisible`, `countExact`, `authorize`, `authorizeMany`, `apply`, `unsafeBypass`, `unsafeUncheckedAggregate`, `unsafeRawWrite` |
| `createPostgresTranslator(policy, bindings)`                                                                                                               | from `lamassu/postgres`: a scope as Postgres SQL, as `where`, `page` and `count`                                                                                                                                                             |
| `checkCandidates`, `checkExactCount`, `checkRelation`, `compareWithReference`, `checkImplies`, `checkBoundaryCoversAllow`, `accessReport`, `memorySources` | from `lamassu/testing`: the test kit, and loaders over values in memory; `arbitraryPrincipal` from `lamassu/testing/arbitrary`                                                                                                               |
| `unchecked(rows)`                                                                                                                                          | marks rows from the datastore as `Unchecked`, which only the gate reads                                                                                                                                                                      |
| `SPEC_VERSION`                                                                                                                                             | the version of the specification this package implements                                                                                                                                                                                     |

`Policy` is a type only: a policy comes from `buildPolicy` or `definePolicy`.

Errors extend `LamassuError`: `LamassuPolicyError`, `LamassuUsageError`, `LamassuRowError`, `LamassuLoaderError`, `LamassuCodeRuleError`, `LamassuDeniedError` and `LamassuApplyError`. A mistake in the call is thrown, as `LamassuUsageError`, including a request field the call doesn't take, so a misspelt `optonal` fails rather than dropping the optional views without a word; a write request whose values can't be written is an answer, not a mistake, so `authorize` and `authorizeMany` return it as `{ outcome: 'invalid', column, message }`, to report to whoever sent the values. A policy belongs to the copy of lamassu that built it: with two copies loaded (two versions installed, or one bundled twice), the other copy refuses it with a `LamassuUsageError` that says so, and `definePolicy(policy.document, { code })` rebuilds it for that copy.
