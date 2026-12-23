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
  - [Unchecked rows and raw queries](#unchecked-rows-and-raw-queries)
  - [Rules](#rules)
  - [Sources](#sources)
  - [Scopes and pages](#scopes-and-pages)
  - [Postgres](#postgres)
  - [Writes](#writes)
  - [Test kit](#test-kit)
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

### Unchecked rows and raw queries

The gate decides on the columns it is handed, so which call to make depends on where the rows came from:

| Rows                                                                      | Call                   | Why                                                                          |
| ------------------------------------------------------------------------- | ---------------------- | ---------------------------------------------------------------------------- |
| selected from the resource's own table, every column as stored            | `filter` or `require`  | the gate decides on the columns it is handed                                 |
| from a join, a raw query or an ORM's, where a column may be another row's | `fromKeys`             | only the key is read; the row is loaded through `load`                       |
| a page or count whose query is a join                                     | a fetcher's `{ keys }` | the same, inside `page` and `countVisible`                                   |
| a copy that may be stale: a cache, a search index                         | `fromCopies`           | decides only what a stale copy can't get wrong; the rest come back `recheck` |
| one row by key                                                            | `read`                 | loads and gates it, and tells no one a missing row from a denied one         |

The wrong call can leak. A join can hand back one row's key with another row's columns, and `filter` would check the first row and return the second's data. `fromKeys` takes a required `mode`, which says whether a denied row is dropped (`'filter'`) or fails the call (`'require'`).

Mark what your data module returns with `unchecked(rows)`. It changes only the type: an `Unchecked<Row>` has no fields to read, and the gate's calls take it as they take a plain row. A lint rule then keeps the database client inside that module, here `src/data/` with `pg` as the client:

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

[Gating reads](https://jacobley.github.io/leyman/packages/lamassu/guides/reads) covers each call.

### Rules

A row is allowed a view when some allow rule holds and no deny rule does. A view with no allow rules allows nothing. Conditions follow SQL's three-valued logic, where a comparison with null is unknown. An unknown allow rule doesn't hold and an unknown deny rule does, so a null, a missing source or a narrower scope can only hide rows. [Writing policies](https://jacobley.github.io/leyman/packages/lamassu/guides/policies) builds a policy up a piece at a time, and [Policy language](https://jacobley.github.io/leyman/packages/lamassu/reference/policy-language) lists every `$` helper, `$.unsafeCode` included.

### Sources

Facts and rows come from loaders you write, given to `createGate` as `sources`. Each is also passed `{ subject, now }`.

| Loader              | Gets            | Returns                                   |
| ------------------- | --------------- | ----------------------------------------- |
| a viewer fact       |                 | the fact's value                          |
| a row fact          | a batch of keys | a `{ key, value }` for each, in any order |
| a resource's `load` | a batch of keys | each row, or `null` for none, in order    |

`null` is an answer, but a missing answer isn't. A loader that leaves a key unanswered, answers one twice, or returns a value of the wrong type throws `LamassuLoaderError` rather than guessing. A fact a deny rule reads must have a source, which the types and `createGate` both check. The [Gate API](https://jacobley.github.io/leyman/packages/lamassu/reference/gate#sources) covers failed loads, memory and concurrent loads.

### Scopes and pages

Checking rows is enough for the rows a page shows, but finding them takes a query. `gate.scope` derives one from the rules, as a filter in plain data, and `lamassu/postgres` writes it as parameterized SQL for any client or ORM. A scope is never narrower than the gate. Where a rule can't be written as a filter, the scope is widened and says so, and the gate still decides every row the query returns.

<!-- twoslash
import type { CursorSeal, Gate, TypesOfPolicy } from 'lamassu';
import { buildPolicy, defineSchema } from 'lamassu';
interface Document {
    id: string;
    workspaceId: string;
    title: string;
}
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
                envelope: { allow: [$.rule('member', $.in($.col('workspaceId'), $.fact('memberWorkspaces')))] },
            },
        }),
    }
);
declare const gate: Gate<TypesOfPolicy<typeof policy>>;
declare const query: (text: string, values: readonly unknown[]) => Promise<Document[]>;
declare const cursor: CursorSeal;
-->

```ts
import { unchecked } from 'lamassu';
import { createPostgresTranslator } from 'lamassu/postgres';

const translator = createPostgresTranslator(policy, {
    document: { table: 'documents', columns: { workspaceId: 'workspace_id' } },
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

A page can come back short, with a `nextCursor` to go on from, when it has fetched `maxFetches` times. That cursor may name a row the principal can't see, so `cursor` is a pair of functions that seal it with a secret of yours. [Scopes and Postgres](https://jacobley.github.io/leyman/packages/lamassu/guides/scopes) covers which rules become a query, and [Pages and counts](https://jacobley.github.io/leyman/packages/lamassu/guides/pages) covers cursors, orders and counts.

### Postgres

The SQL selects what the gate allows as long as the database compares values as the gate does. The gate can't check two things:

- Strings compare by code unit. Keep compared columns `text` or `varchar` with a deterministic collation, since `char(n)`, `citext` and nondeterministic collations match rows the gate doesn't. Hand the gate a `uuid` or a `numeric` as the database writes it back.
- A table behind a record or boolean fact holds at most one row per key (and subject), so give it a unique constraint.

The [Postgres translator](https://jacobley.github.io/leyman/packages/lamassu/reference/postgres) reference has the bindings, the SQL and `timestamptz` columns.

A driver's `bigint` and `Date` values go to the gate as they are, and a few other encodings, such as the strings `pg` returns for `int8`, [need mapping first](https://jacobley.github.io/leyman/packages/lamassu/guides/reads#values-from-a-database).

### Writes

A write has to be checked before it happens. A resource's rules can hold `writes` beside `views`, `gate.authorize` decides one write by them, and `gate.apply` hands what was approved to your own applier:

<!-- twoslash
import type { Applier, Gate, TypesOfPolicy } from 'lamassu';
import { buildPolicy, defineSchema } from 'lamassu';
const policy = buildPolicy(
    defineSchema({
        subject: 'string',
        resources: {
            document: { key: 'id', columns: { id: 'string', title: 'string' }, views: { envelope: ['id', 'title'] } },
        },
    }),
    {
        document: $ => ({
            views: { envelope: { allow: [] } },
            writes: {
                target: 'envelope',
                references: {},
                groups: { content: { columns: ['title'], rules: { allow: [] } } },
                create: { rules: { allow: [] }, after: { keepsVisible: 'envelope' } },
                update: { allow: [] },
                delete: { allow: [] },
                ops: { edit: { groups: ['content'], after: { keepsVisible: 'envelope' } } },
            },
        }),
    }
);
type Types = TypesOfPolicy<typeof policy>;
declare const gate: Gate<Types>;
declare const applier: Applier<Types['resources']['document']['input']>;
-->

```ts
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

The gate checks the rows your applier returns, not what it wrote. So a create must only insert, never upsert, and the applier runs in a transaction that you roll back on `conflict`. [Writes and appliers](https://jacobley.github.io/leyman/packages/lamassu/guides/writes) has the write rules, a whole applier, upserts, and the locks that close the gap between check and write.

### Test kit

`lamassu/testing` checks the parts of a data layer the gate can't check for you, under any test runner:

| Check                      | Fails when                                                                                                                           |
| -------------------------- | ------------------------------------------------------------------------------------------------------------------------------------ |
| `checkCandidates`          | a candidate fetcher, fetched to its end, misses a row the gate allows, repeats one, or returns one an exact scope rules out          |
| `checkExactCount`          | `countExact`'s count differs from the rows the gate allows                                                                           |
| `checkRelation`            | a relational fact's loader answers other than what its relation's rows hold (a set's elements, the one record, whether a row exists) |
| `compareWithReference`     | the gate and a reference model you write apart from the policy decide a row and view differently                                     |
| `checkImplies`             | a row allowed one view (`body`) isn't allowed another (`envelope`)                                                                   |
| `checkBoundaryCoversAllow` | a service acting about a subject sees less than the subject does                                                                     |

[Testing policies](https://jacobley.github.io/leyman/packages/lamassu/guides/testing) shows each one, and `accessReport`, which writes who can see what as a table to commit.

## API

- [Gate API](https://jacobley.github.io/leyman/packages/lamassu/reference/gate): `createGate`, every method of a gate, and the other exports.
- [Policy language](https://jacobley.github.io/leyman/packages/lamassu/reference/policy-language): `defineSchema`, `buildPolicy`, `describePolicy`, and `definePolicy` for a policy read from a file.
- [Principals and services](https://jacobley.github.io/leyman/packages/lamassu/guides/principals): users, agents, services and `closeScope`.
- [Explain and audit](https://jacobley.github.io/leyman/packages/lamassu/guides/explain-and-audit): the verdicts `explain` returns, and what the audit sink receives.
- [Search copies](https://jacobley.github.io/leyman/packages/lamassu/guides/search): `fromCopies`, for rows from a cache or a search index.
- [Errors](https://jacobley.github.io/leyman/packages/lamassu/reference/errors): what each call throws, all extending `LamassuError`.
