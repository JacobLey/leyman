# demo-lamassu-documents

Documents in an org hierarchy, gated by lamassu on Postgres, with one data layer on the pg driver and one on Drizzle, both held to the policy by lamassu's test kit.

An app that lists documents has to decide, for every row, whether the user may see it. In this domain that depends on more than the row: orgs sit under parent orgs (a parent can have thousands of sub-orgs), and an admin of any org above a document's org may see it. A document can be sent to another org, shared with a user until a date, or sit in a folder shared with a user (which shares every folder below it too). An archived document, one under a legal hold, or anything at all for a suspended user, stays hidden.

[lamassu](../../tools/lamassu/ts) checks each row the app reads against a policy written as data. Checking rows after the fact is not enough for a list, though: a page of 50 for a user who can see 60 documents out of 250,000 should not read 250,000 rows to find them. The policy's row facts here are relational, meaning each one is read from a table, so lamassu's Postgres translator can turn the user's rights into a `WHERE` clause and the database returns only what the gate will allow. The gate still checks every row it gets back.

This demo is the data layer for that: the policy, and the loaders and candidate queries the gate reads through, written twice, once with plain `pg` queries and once with Drizzle, so the two can be compared side by side. Both are held to the policy by lamassu's test kit against a real Postgres.

```
request ─► createGate(documentsPolicy, { principal, now, sources })
              │
              ├─ gate.page ─► fetchDocuments(scope) ─► translator SQL ─► documents
              │               fetchNewest(scope, order)
              ├─ viewer facts, once per request ─────────────────────► memberships, org_admins,
              │                                                         folder_shares, users
              ├─ row facts, one query per batch of rows ─────────────► org_closure, folder_closure,
              │                                                         doc_shares, legal_holds
              └─ folders and documents by key ───────────────────────► folders, documents
```

It's a worked example rather than a package, and isn't published. The code is in [`src`](./src): the policy in [`src/lib/policy.ts`](./src/lib/policy.ts), the cursor seal in [`src/lib/cursor.ts`](./src/lib/cursor.ts), and the two data modules in [`src/data`](./src/data).

## Example

A data module is made once, from the app's pool, and serves every request. Each request makes its own gate:

<!-- twoslash
declare const databaseUrl: string;
declare const cursorSecret: Uint8Array;
declare const userId: number;
declare const request: { readonly cursor?: string };
-->
```ts
import { createCursorSeal, createPgDocuments, documentsPolicy, newestFirst } from '@leyman/demo-lamassu-documents';
import { createGate } from 'lamassu';
import pg from 'pg';

const pool = new pg.Pool({ connectionString: databaseUrl });
const data = createPgDocuments(pool);
// 32 bytes from the app's secret store
const cursor = createCursorSeal(cursorSecret);

// Per request
const gate = createGate(documentsPolicy, {
    principal: { kind: 'user', id: userId },
    now: Date.now(),
    audit: () => {},
    sources: data.sources,
});

const { visible, nextCursor } = await gate.page('document', {
    views: ['envelope'],
    fetch: data.fetchDocuments,
    // Seals nextCursor, and opens the `after` the client sends back
    cursor,
    after: request.cursor ?? null,
    limit: 50,
    maxFetches: 2,
});
// The same list, newest first
const newest = await gate.page('document', {
    views: ['envelope'],
    order: newestFirst,
    fetch: data.fetchNewest,
    cursor,
    after: request.cursor ?? null,
    limit: 50,
    maxFetches: 2,
});
const total: number = await gate.countExact('document', {
    views: ['envelope'],
    count: data.countDocuments,
});
```

A page's `nextCursor` names the last document it looked at, which the user may not be allowed to see, and the client hands it back as the next `after`. `createCursorSeal` seals it with AES-256-GCM under the app's secret, so the client can neither read it nor send one of its own making; a cursor that doesn't open fails the call with `LamassuUsageError`.

`newestFirst` is `[{ column: 'createdAt', direction: 'desc' }]`: the page comes newest first, then by id where two documents were created in the same millisecond. Its cursor holds the last document's `createdAt` beside its id, so the next page starts after it without looking it up again, even if it has been deleted since. That is one more reason to seal it: the last document looked at may be one the user can't see, and a plain cursor would tell them when it was created.

`createDrizzleDocuments(drizzle({ client: pool }))` returns the same `sources`, `fetchDocuments` and `countDocuments`, written with Drizzle, plus `sharedWithMe` (see [A join through `fromKeys`](#a-join-through-fromkeys)). Neither module ever ends the pool or database it was given.

## The policy

[`src/lib/policy.ts`](./src/lib/policy.ts) declares it with lamassu's typed builder, `defineSchema` and `buildPolicy`. A folder's envelope is allowed to members of its workspace, and to anyone it, or a folder above it, is shared with. A document's envelope is allowed to its author, members of its workspace, admins of its org or of the org it was sent to (or of any org above either), anyone it is shared with for the envelope until the share expires, and anyone allowed to see its folder (`$.visible('folder.envelope', ['folderId'])`). Deny rules hide archived documents, documents under a legal hold, and everything from a suspended user.

The viewer facts are what the request knows about the user: their workspaces, the orgs they administer, the folders shared with them (with expired shares already dropped), and whether they are suspended. Each is loaded once per request.

Every row fact is relational, so the translator can write each rule as SQL. The binding in [`src/data/translator.ts`](./src/data/translator.ts) says which table each one is read from:

| Fact                          | Relation                                            | Value                                                 |
| ----------------------------- | --------------------------------------------------- | ----------------------------------------------------- |
| `folder.folderAncestors`      | `folder_closure` on `descendant_id`                 | the folder and every folder above it                  |
| `document.orgAncestors`       | `org_closure` on `descendant_id` = `orgId`          | the document's org and every org above it             |
| `document.recipientAncestors` | `org_closure` on `descendant_id` = `recipientOrgId` | the same for the org it was sent to, or none          |
| `document.share`              | `doc_shares` on `document_id` and `user_id`         | the subject's share (its views and expiry), or `null` |
| `document.legalHold`          | `legal_holds` on `document_id`                      | whether the document is held                          |
| `document.workspace`          | `workspaces` on `id` = `workspaceId`                | the document's workspace (its org), or `null`         |

Hierarchies are kept as closure tables ([`schema.sql`](./schema.sql)): a row for each org with every org above it, itself included. That makes "an admin of any org above" a set fact the loader reads in one query, and the translator writes as `org_id IN (SELECT descendant_id FROM org_closure WHERE ancestor_id = ANY($1))`. A loader that walked the tree with a recursive query would be an opaque fact, with no table for the translator to read, so the scope would be widened to every document there and the gate would do all the filtering.

For this policy the translator's scope is exact for every principal: the SQL selects exactly the rows the gate allows, which the tests check. So a page is one query that returns only visible rows, and `countExact` counts in SQL without loading anything.

## Who can see what

The tests seed a small world: orgs 1 above 2 above 3, 4 above 5, and 6 alone, a workspace per org, a few folders, and 18 documents. ada is a member of workspace 2 with a share of document 3. bob administers org 1. cy holds shares of documents in workspace 6 that are active, expired, expiring at exactly `now`, granted for the body only, or of an archived document. dee holds a share of folder 42 (so 43 below it too) and an expired one of folder 61. eve is suspended, though she is a member, an admin and holds a share. fay administers org 5, which documents 10 and 17 were sent to. gus wrote most documents and has no other rights, and hal holds a folder share that expires at exactly `now`. dee's agent acts for dee on document envelopes, its scope `closeScope(documentsPolicy, ['document.envelope'])`: a document's envelope delegates to its folder's, and a delegation outside the scope can only hide rows, so `closeScope` adds `folder.envelope`, and the agent sees what dee sees. Listed alone, `document.envelope` would hide every document dee sees only through a folder. support is an unbounded service, which only the deny rules hold back. Document 4 and 18 are archived, and 5 and 17 are under a legal hold.

`accessReport` from `lamassu/testing` writes who can see what, and [a test](./test/integration/access-report.spec.ts) fails unless this table is what it writes:

| id  | ada      | bob      | cy       | dee      | eve | fay      | gus      | hal | dee's agent | support  |
| --- | -------- | -------- | -------- | -------- | --- | -------- | -------- | --- | ----------- | -------- |
| 1   | -        | envelope | -        | -        | -   | -        | envelope | -   | -           | envelope |
| 2   | envelope | envelope | -        | -        | -   | -        | -        | -   | -           | envelope |
| 3   | envelope | envelope | -        | -        | -   | -        | envelope | -   | -           | envelope |
| 4   | -        | -        | -        | -        | -   | -        | -        | -   | -           | -        |
| 5   | -        | -        | -        | -        | -   | -        | -        | -   | -           | -        |
| 6   | -        | -        | -        | -        | -   | -        | envelope | -   | -           | envelope |
| 7   | -        | -        | -        | envelope | -   | -        | envelope | -   | envelope    | envelope |
| 8   | -        | -        | -        | envelope | -   | -        | envelope | -   | envelope    | envelope |
| 9   | -        | -        | -        | -        | -   | envelope | envelope | -   | -           | envelope |
| 10  | -        | -        | -        | -        | -   | envelope | envelope | -   | -           | envelope |
| 11  | -        | envelope | -        | -        | -   | -        | envelope | -   | -           | envelope |
| 12  | -        | -        | envelope | -        | -   | -        | envelope | -   | -           | envelope |
| 13  | -        | -        | envelope | -        | -   | -        | envelope | -   | -           | envelope |
| 14  | -        | -        | -        | -        | -   | -        | envelope | -   | -           | envelope |
| 15  | -        | -        | -        | -        | -   | -        | envelope | -   | -           | envelope |
| 16  | -        | -        | -        | -        | -   | -        | envelope | -   | -           | envelope |
| 17  | -        | -        | -        | -        | -   | -        | -        | -   | -           | -        |
| 18  | -        | -        | -        | -        | -   | -        | -        | -   | -           | -        |

Committed, a table like this shows every change of access in review: a policy change that lets one more principal see one more row changes one cell.

## Two data modules

Both modules return a `DocumentsData`: the gate's `sources` (viewer facts, row facts, and folders and documents by key), a candidate fetcher, and a count. Nothing in them holds a principal: each loader gets the subject and `now` from the gate calling it. They are kept small and parallel, so they read best side by side:

|                      | [`pg`](./src/data/pg.ts)                               | [Drizzle](./src/data/drizzle.ts)                                                        |
| -------------------- | ------------------------------------------------------ | --------------------------------------------------------------------------------------- |
| Loaders              | parameterized SQL strings, one query per batch of keys | the query builder over [table definitions](./src/data/tables.ts)                        |
| Candidates           | the translator's `page` query, run as it is            | the translator's `where`, inside a builder query with its own cursor and order          |
| Newest first         | the translator's `page` query, given the page's order  | the translator's `where`, inside a builder query ordered by `createdAt` and then `id`   |
| Count                | the translator's `count` query                         | `count()` in a builder query, with `where` in its `any` shape                           |
| `bigint` columns     | read as numbers by a type parser set on each query     | read as numbers by the table definitions (`mode: 'number'`)                             |
| An unbounded service | its null subject matches no row in SQL                 | skipped before querying (`eq` takes no `null`)                                          |
| Writes               | [`writePgDocuments`](./src/data/pg-writes.ts)          | [`writeDrizzleDocuments`](./src/data/drizzle-writes.ts) (see [On Drizzle](#on-drizzle)) |

The `page` query writes one `SELECT` per allow rule, merged by `UNION`, so each can use its own index. The Drizzle module uses `where` instead, which shows how the translator's SQL goes into a query of your own, but it is one `WHERE` with an `OR` of every rule, and Postgres plans it differently. Drizzle could run the `page` query just as well, through `db.execute`, if the rows were then mapped by hand.

### The translator's SQL in Drizzle

The translator returns `{ text, values }` with `$1`, `$2`... placeholders, and Drizzle numbers the parameters of a whole query itself, so a fragment can't keep its own numbers. The translator also returns `strings`, the SQL around the placeholders as a tagged template splits it, and `fromPostgresQuery` rebuilds the fragment from those, as `sql.raw` for each string and `sql.param` for each value between them:

<!-- twoslash
import type { Scope } from 'lamassu';
declare const scope: Scope;
-->
```ts
import { documentsTranslator, fromPostgresQuery } from '@leyman/demo-lamassu-documents';

// The translator's fragment refers to the table by the alias it is given: here the table's own name, as Drizzle
// writes it in the FROM clause
const inScope = fromPostgresQuery(documentsTranslator.where(scope, { alias: 'documents' }));
```

Splitting `text` on `$n` instead would break on a name: `$` is legal in a Postgres identifier, so a column bound as `workspace$2` reads as a placeholder. An array value stays one parameter, as `= ANY($1)` expects.

### What the loaders must answer

A relational fact's loader must answer exactly what its table holds, or the gate and the translator's SQL disagree. Two things are easy to get wrong:

- No time filter in a row fact. The share loader returns the subject's shares whether they have expired or not, because the expiry is the rule's to judge (`expiresAt > now`), and the translator writes that comparison into the SQL. A loader that dropped expired shares would agree with the gate but not with its relation. A viewer fact may filter by time, since the scope reads the value the gate loaded: `sharedFolders` drops expired folder shares in its query.
- A closure includes the row itself. `org_closure` has a row with depth 0 for every org, so "an admin of this org or one above it" is one set, and a loader that read only parents would miss admins of the org itself.

A null key (a document sent to no org) matches no row. The gate gives it the empty value without calling the loader, and both loaders answer it with the empty set anyway.

### A join through `fromKeys`

A query the gate has no say over, like a join, can return one row's key next to another row's columns, and the gate would check the first row and hand back the second's data. So such a query returns only keys, and `gate.fromKeys` loads each row by key through the module's `load` and checks that:

<!-- twoslash
import type { Gate } from 'lamassu';
import type { DocumentsPolicy } from '@leyman/demo-lamassu-documents';
declare const databaseUrl: string;
declare const userId: number;
declare const gate: Gate<DocumentsPolicy>;
-->
```ts
import { createDrizzleDocuments } from '@leyman/demo-lamassu-documents';
import { drizzle } from 'drizzle-orm/node-postgres';
import pg from 'pg';

const orm = createDrizzleDocuments(drizzle({ client: new pg.Pool({ connectionString: databaseUrl }) }));

// doc_shares joined to documents, newest first: only each document's id leaves the query
const keys = await orm.sharedWithMe(userId, { limit: 20 });
const { visible, deniedCount } = await gate.fromKeys('document', keys, {
    views: ['envelope'],
    mode: 'filter',
});
```

`sharedWithMe` doesn't filter expired shares or shares of other views: the gate does. For cy in the tests it finds six documents and the gate keeps two, in the join's order.

### Keeping the client in `src/data`

Every row the modules return is marked with `unchecked(...)`, which only changes its type: an unchecked row has no fields to read until the gate returns it. That only holds if nothing else queries the database, so [`eslint.config.js`](./eslint.config.js) forbids importing `pg` or `drizzle-orm` anywhere in `src` but `src/data`.

## Writes

A read is checked after the query: the gate sees each row before the app does. A write has to be checked before it happens, and the check has to still hold when it lands. Between the gate deciding and the `UPDATE`, another transaction can revoke the admin role that allowed it, place a legal hold on the document, or change the row. Each of those is a write the gate allowed on a state that no longer exists.

The policy's write rules sit next to its view rules. Only those who see a document can write it (anyone else gets `not-found`), and of those only its author, members of its workspace and admins of its org update it: a sharee only reads. The author and members may rename it, though not to a blank title; members may file it in a folder they see, which the `folderId` reference checks against the folder's own view; admins may archive it, which hides it from everyone, so the op says it may lose visibility, and delete it. A member creates documents of their own in their workspace, in that workspace's org and sent to no org. A document's org decides which admins see, archive and delete it, and the org it was sent to puts it in that org's admins' lists, so a create that chose either could hide a document from its own org's admins, hand it to another org's, or push it into another org's list. The org must be the workspace's, which the create reads as a row fact keyed by `workspaceId` (`document.workspace`, relational like the rest), and no op sends a document, so a create can't either. `schema.sql` holds the database to the same: a composite foreign key from `documents (workspace_id, org_id)` to `workspaces (id, org_id)` refuses a document in another org than its workspace's, even one written around the gate.

[`src/data/pg-writes.ts`](./src/data/pg-writes.ts) runs one write in a transaction on the pg driver, and [`src/data/drizzle-writes.ts`](./src/data/drizzle-writes.ts) on Drizzle. The app makes the gate inside it, from the transaction's sources, decides, and applies:

<!-- twoslash
import type { AuditEntry } from 'lamassu';
declare const databaseUrl: string;
declare const userId: number;
declare const audit: (entry: AuditEntry<number>) => void;
-->
```ts
import { documentsPolicy, writePgDocuments } from '@leyman/demo-lamassu-documents';
import { createGate } from 'lamassu';
import pg from 'pg';

const pool = new pg.Pool({ connectionString: databaseUrl });

const result = await writePgDocuments(pool, async write => {
    const gate = createGate(documentsPolicy, {
        principal: { kind: 'user', id: userId },
        now: Date.now(),
        audit,
        sources: write.sources,
    });
    const decided = await gate.authorize('document', {
        op: 'rename',
        key: { id: 2 },
        patch: { title: 'Team plan, v2' },
        views: ['envelope'],
    });
    // Forbidden, not found or invalid: nothing to write
    if (decided.outcome !== 'approved') {
        return decided;
    }
    // `ok` with the envelope as written, or `conflict`
    return gate.apply(decided.approval, write.applier);
});
```

The transaction commits when the callback returns, and rolls back when it throws or the applier found a conflict (below). A gate is spent once it applies, so a second write, or a retry after `conflict`, takes a new gate, and here a new transaction.

A connection can be lost between two of the transaction's queries, when Postgres restarts or fails over. The client then emits an `error` event, which ends the process if nothing listens, and a pool listens only to the clients it isn't lending. So `writePgDocuments` listens while it holds one: the write rejects, with the callback's own error if it threw one, and Postgres rolls it back.

### What a write locks

The write's loaders are the read loaders with a lock clause. Locked rows stay as the gate read them until the transaction ends, so the decision still holds when the write lands:

| Rows                                                                                                    | Lock         | So that                                                                                                           |
| ------------------------------------------------------------------------------------------------------- | ------------ | ----------------------------------------------------------------------------------------------------------------- |
| the documents written                                                                                   | `FOR UPDATE` | a second write of one waits, then decides on the row the first left                                               |
| the subject's `memberships`, `org_admins`, `folder_shares` and `doc_shares` rows, and their `users` row | `FOR SHARE`  | a revoke or a suspension waits for the write to commit; a write that loads after one commits doesn't find the row |
| `workspaces`, `org_closure`, `folder_closure` and `folders`                                             | none         | they change rarely: a write reads them as they were when it loaded them                                           |
| `legal_holds`                                                                                           | none         | a hold is an absent row, which can't be locked, so placing one locks the document instead                         |

`FOR SHARE` and not `FOR KEY SHARE`: a revoke that's an `UPDATE` of a column that isn't part of a key (say, setting `revoked_at`) goes straight past `FOR KEY SHARE`. Only the rows a decision loads are locked, and the gate loads only what it needs to decide.

Two costs come with this. The share lock on the subject's `users` row makes any update of that row (a profile edit, say) wait until the subject's open writes commit. And a legal hold is only safe if whoever places one locks the document first (`SELECT ... FOR UPDATE`, then the insert, in one transaction): nothing in the schema enforces that, so it is a rule for every writer of `legal_holds`.

The gate keeps every row and fact it loads, and never loads one again. So the gate that decides a write must be made from the transaction's sources, after `BEGIN`: a gate made earlier, on the pool's sources, would decide on what it read without any lock.

### The applier

The applier writes each row the approval holds, as one statement, one after another on the transaction's client, and returns it as written:

- An update sets only the columns that changed, `WHERE` the key is `=` the row's and every other column still has the value the gate decided on (`IS NOT DISTINCT FROM`, so nulls match; no index serves it, so the key is matched with `=`, which the primary key serves). With the row locked that's belt and braces; without the lock, it's what stops a write landing on a row someone else changed since.
- An update that changes nothing (a patch of values the row already holds) is approved with an empty `set`: the applier writes nothing and reads the row back under the same condition.
- A create only inserts, with `ON CONFLICT (id) DO NOTHING`: the gate doesn't check that a key is free, and the row holding it may be one the writer can't see. An upsert here would overwrite that row with only the create rules checked.
- A delete deletes `WHERE` the row is as decided. A document's shares go with it (`ON DELETE CASCADE`); a held one can't be written at all.

A statement that finds nothing returns `null`, which `apply` reports as `conflict`. By then the approval's other rows are written, so the write rolls the transaction back, and an all-or-nothing approval writes all its rows or none. Whatever the applier returns is checked against the approval: a row that came back different fails with `LamassuApplyError`. A timestamp the app handed in as a `Date` is stored as its milliseconds.

### The tripwire

[`schema.sql`](./schema.sql) puts a statement trigger on `documents` that refuses any write unless the transaction-local setting `authz.plan` is set. The applier sets it to the op (`document.rename`) before it writes, and `write.unsafeRawWrite(gate, { reason }, sql, values)` sets it to `unsafe:<reason>`, after `gate.unsafeRawWrite` has reported the write and its reason to the audit sink. So a write to documents that forgot the gate fails:

```text
ERROR: write to documents outside an approved write: use the gate, or unsafeRawWrite with a reason
```

It catches mistakes, not hostile code: anything holding a connection can set `authz.plan` itself. The seeds set it for their session (`SET authz.plan = 'unsafe:seed'`).

### On Drizzle

`writeDrizzleDocuments(db, run)` is the same write on Drizzle, with the same locks, applier and tripwire, and every write test runs on both. A raw write is one `sql` statement, whose values Drizzle binds as parameters:

<!-- twoslash
import type { AuditEntry } from 'lamassu';
declare const databaseUrl: string;
declare const userId: number;
declare const audit: (entry: AuditEntry<number>) => void;
-->
```ts
import { documentsPolicy, writeDrizzleDocuments } from '@leyman/demo-lamassu-documents';
import { sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import { createGate } from 'lamassu';
import pg from 'pg';

const pool = new pg.Pool({ connectionString: databaseUrl });
// A connection lost during a transaction, which ends the process when nothing listens
pool.on('connect', client => client.on('error', console.warn));
const db = drizzle({ client: pool });

const trimmed: number | null = await writeDrizzleDocuments(db, async write => {
    const gate = createGate(documentsPolicy, {
        principal: { kind: 'user', id: userId },
        now: Date.now(),
        audit,
        sources: write.sources,
    });
    return write.unsafeRawWrite(
        gate,
        { reason: 'trim titles' },
        sql`UPDATE documents SET title = trim(title) WHERE workspace_id = ${6}`
    );
});
```

Where it differs from the pg module, Drizzle has its own way to say the same thing:

- The transaction is `db.transaction(...)`, which commits when the callback returns and rolls back when it throws. It takes a client from the pool itself and doesn't listen for that client's `error` event, so the app listens on every client of its pool, as above.
- The write's loaders are the read module's builder queries (`drizzleSources`), each made dynamic (`$dynamic()`) so the same query can end in `.for('update')` or `.for('share')`, or in nothing for a read. The documents are loaded in key order in both modules, so two writes of several documents lock them in the same order.
- The applier's update and delete hold each column to the value the gate decided on with `eq`, or `isNull` for a null: Drizzle has no `IS NOT DISTINCT FROM`, and for a known value the two mean the same. A create uses `onConflictDoNothing({ target: documents.id })`, and each statement returns the row with `.returning()`, under the table definition's names, which are the policy's.
- The table definitions' columns are numbers, so the applier stores a `Date` as its milliseconds and a `bigint` as a number, which loses nothing, since the gate has checked it is a safe integer. The pg applier hands a `bigint` to the driver as it is.

## Testing

The tests run against a Postgres database of their own per test, from [pg-dolly](../../tools/pg-dolly), cloned from a template of `schema.sql` and the seed above ([`test/helpers/seed.ts`](./test/helpers/seed.ts)). For each data module and each of the ten principals, they use [lamassu's test kit](../../tools/lamassu/ts):

- `checkCandidates` fetches every candidate through the module's fetcher, two at a time, and fails on a row the gate allows that the fetcher missed, or a row it returned that the exact scope rules out. Every principal's scope reports itself exact, which the tests assert.
- `checkExactCount` compares the module's count with the rows the gate allows.
- `compareWithReference` compares the gate with a reference model in [`test/helpers/principals.ts`](./test/helpers/principals.ts), written from the policy's description rather than its rules.
- `checkRelation` compares each relational loader with the seeded rows of its relation, including keys with no rows, a null key, and each user's shares.

A walk through `gate.page`, two documents a page, returns the same pages from both modules, and the documents the reference model allows, in key order and newest first. Another test reads `sharedWithMe` through `fromKeys`.

[The write tests](./test/integration/writes.spec.ts) apply each kind of write (a create over a taken key, an update that changes nothing, and an all-or-nothing approval that conflicts on one row and writes none among them), refuse a create in another org than its workspace's or sent to an org, and a document in another org written straight to the database, check that statements go one at a time and match the key by its index, check the tripwire, and run the races, for each data module, each race on two connections, waiting until Postgres reports one blocked on a lock before going on:

- bob decides to archive document 1 as an admin of org 1, then his admin role is revoked: the revoke waits for the archive to commit.
- The revoke is made but not committed, then bob decides: his write waits, and once the revoke commits it decides without the role, and finds nothing to archive.
- The same with the pool's sources, which don't lock: the revoke commits at once, and bob's archive still lands after it.
- A legal hold is placed by locking the document first: bob's write waits, then finds the document held, and so not there.
- Two renames of one document in two transactions: the second waits and renames the first's result.
- The same two renames decided without locks: the second finds the row changed and gets `conflict`.

## Benchmark

The bench lists documents for the seven personas of the [spike this demo grew out of](./test/bench/seed.sql), on 250,000 documents in 10,251 orgs, where org 1 has 5,250 orgs below it. It creates its own database, `lamassu_bench`, on the server in `DATABASE_URL` (dropping it first if it exists), loads `schema.sql` and [`test/bench/seed.sql`](./test/bench/seed.sql), and pages each persona's documents through `gate.page` in pages of 50, at most 20 fetches a page and 10 pages a persona, a new gate per page as a request would make. It compares five fetchers: the pg module's, the Drizzle module's, a baseline that ignores the scope and fetches every document in key order, with the pg module's loaders, and each module's newest-first fetcher, paging with `order: newestFirst`. Every query sent through the pool is counted: fetches, fact loads and row loads.

```sh
nx run @leyman/demo-lamassu-documents:bench -- 10   # iterations per persona and fetcher, after one to warm up; 10 by default
```

It takes under a minute, most of it the baseline. It isn't part of `verify`, and isn't cached. [A test](./test/integration/bench.spec.ts) runs the same code on the small seed, and the script fails if the two data modules list different documents for a persona, in either order.

Run on 2026-12-17, in the devcontainer: an OrbStack Linux VM on Apple silicon with 14 cores (`node -p os.cpus()[0].model` prints `unknown` there), and Postgres 18.6 in its sidecar. Latencies are per page, over the pages of the 10 measured walks.

| Persona                           | Fetcher                    | Pages | Rows | Queries per page | p50 ms | p95 ms |
| --------------------------------- | -------------------------- | ----- | ---- | ---------------- | ------ | ------ |
| 20001 admin of the big parent     | pg (translator page)       | 10    | 500  | 8.0              | 2.5    | 3.2    |
| 20001 admin of the big parent     | Drizzle (translator where) | 10    | 500  | 8.0              | 4.2    | 5.5    |
| 20001 admin of the big parent     | baseline (no scope)        | 10    | 500  | 28.5             | 6.2    | 8.1    |
| 20001 admin of the big parent     | pg, newest first           | 10    | 500  | 8.0              | 2.7    | 4.2    |
| 20001 admin of the big parent     | Drizzle, newest first      | 10    | 500  | 8.0              | 4.3    | 5.4    |
| 20002 admin of a sub-org          | pg (translator page)       | 10    | 500  | 8.0              | 12.6   | 18.3   |
| 20002 admin of a sub-org          | Drizzle (translator where) | 10    | 500  | 8.0              | 3.3    | 4.4    |
| 20002 admin of a sub-org          | baseline (no scope)        | 10    | 76   | 144.0            | 38.3   | 44.8   |
| 20002 admin of a sub-org          | pg, newest first           | 10    | 500  | 8.0              | 15.4   | 19.7   |
| 20002 admin of a sub-org          | Drizzle, newest first      | 10    | 500  | 8.0              | 5.6    | 8.0    |
| 20003 member of a large workspace | pg (translator page)       | 10    | 500  | 6.0              | 8.6    | 11.5   |
| 20003 member of a large workspace | Drizzle (translator where) | 10    | 500  | 6.0              | 1.7    | 2.2    |
| 20003 member of a large workspace | baseline (no scope)        | 10    | 396  | 144.0            | 35.5   | 42.6   |
| 20003 member of a large workspace | pg, newest first           | 10    | 500  | 6.0              | 9.5    | 11.3   |
| 20003 member of a large workspace | Drizzle, newest first      | 10    | 500  | 6.0              | 2.2    | 2.9    |
| 20004 holder of 60 shares         | pg (translator page)       | 2     | 56   | 8.5              | 1.4    | 3.0    |
| 20004 holder of 60 shares         | Drizzle (translator where) | 2     | 56   | 8.5              | 6.4    | 27.9   |
| 20004 holder of 60 shares         | baseline (no scope)        | 10    | 4    | 144.0            | 36.9   | 43.7   |
| 20004 holder of 60 shares         | pg, newest first           | 2     | 56   | 9.0              | 1.7    | 2.7    |
| 20004 holder of 60 shares         | Drizzle, newest first      | 2     | 56   | 9.0              | 29.7   | 32.5   |
| 20005 admin of a recipient org    | pg (translator page)       | 8     | 393  | 8.0              | 2.3    | 4.0    |
| 20005 admin of a recipient org    | Drizzle (translator where) | 8     | 393  | 8.0              | 6.6    | 8.0    |
| 20005 admin of a recipient org    | baseline (no scope)        | 10    | 13   | 144.0            | 39.1   | 45.6   |
| 20005 admin of a recipient org    | pg, newest first           | 8     | 393  | 8.0              | 2.4    | 3.7    |
| 20005 admin of a recipient org    | Drizzle, newest first      | 8     | 393  | 8.0              | 16.1   | 25.4   |
| 20006 holder of 5 folder shares   | pg (translator page)       | 10    | 500  | 11.0             | 7.5    | 8.9    |
| 20006 holder of 5 folder shares   | Drizzle (translator where) | 10    | 500  | 11.0             | 3.1    | 4.0    |
| 20006 holder of 5 folder shares   | baseline (no scope)        | 10    | 241  | 144.0            | 36.8   | 42.0   |
| 20006 holder of 5 folder shares   | pg, newest first           | 10    | 500  | 11.0             | 7.7    | 10.2   |
| 20006 holder of 5 folder shares   | Drizzle, newest first      | 10    | 500  | 11.0             | 4.5    | 6.0    |
| 20007 member, sharee and admin    | pg (translator page)       | 9     | 421  | 9.0              | 2.6    | 3.7    |
| 20007 member, sharee and admin    | Drizzle (translator where) | 9     | 421  | 9.0              | 8.4    | 9.9    |
| 20007 member, sharee and admin    | baseline (no scope)        | 10    | 14   | 144.0            | 36.6   | 43.3   |
| 20007 member, sharee and admin    | pg, newest first           | 9     | 421  | 8.9              | 2.9    | 4.2    |
| 20007 member, sharee and admin    | Drizzle, newest first      | 9     | 421  | 8.9              | 18.7   | 25.6   |

- Both data modules send the same queries, 6 to 11 a page: one fetch, the four viewer facts, and the row facts and folders the gate still needs. Every candidate they fetch is visible, so a page is full after one fetch, and the walk ends when the visible documents do (2 pages for the holder of 60 shares, some of which are archived or held).
- The baseline sends 144 queries a page, since a page takes its 20 fetches of 50 candidates and loads row facts for each. Even so it lists 4 documents in 10 pages for the holder of 60 shares, where the others list all 56 in 2. Only for the admin of the big parent, who may see a third of all documents, does it keep up.
- The query shape matters more than pg or Drizzle. The translator's `page` query (the pg module) is fastest when the visible documents are few and scattered: for the holder of 60 shares, each rule's `SELECT` finds its few rows by index, where the single `WHERE` of the Drizzle module walks the documents in key order until it has found 50, which takes 28 ms at the 95th percentile. For a member of a large workspace it is the other way round. The single `WHERE` stops after the first 50 documents in that workspace, but the union is as slow as its slowest `SELECT`. Each `SELECT` holds the cursor and the limit itself, so it stops after 50 rows when Postgres reads it in key order. Postgres picks that plan from its row estimates, though, and this seed is skewed: it expects a few dozen documents in the workspace's folders, so it fetches all 7,783 by folder and sorts them to keep 50 (for the admin of a sub-org, the `SELECT` for documents sent to their orgs reads 17,617).
- Both shapes select the same rows, and neither is faster for every persona: the union is slower for the admin of a sub-org, the member and the holder of folder shares, and the single `WHERE` for the other four. Which one wins depends on the user, so a choice of shape per list would only pick which users wait. `page` is always the union; `where` is there for a query of your own.
- Newest first costs about what key order does, given an index on `(created_at DESC, id)` beside each index on `id`, all in `schema.sql`: each rule's `SELECT` reads its newest rows from its index and stops at the page's limit, and the Drizzle module's single `WHERE` walks the documents newest first as it walks them by key otherwise, so it is as slow for the scattered personas, and slower (the holder of 60 shares and the admin of a recipient org) where it finds fewer of them early. Without those indexes, a newest-first page took 20 to 33 ms at the median for both modules for the two admins of large orgs, since each `SELECT` read every row it matched and sorted them.

## Not covered

- Writing orgs and folders. Keeping `org_closure` and `folder_closure` up to date when an org or folder moves is the app's job, in the same transaction as the move.
- Shares to groups. A `keyAndSubject` relation matches the subject alone; a share to a group the user belongs to would need a view joining shares to group membership, as the relation the binding names.
- Migrations. `schema.sql` is the source of the schema, and the Drizzle tables describe only the columns the module reads, with nothing to check them against it but the tests.
- Listing folders, and other views such as a document's body: one view keeps the example small.
