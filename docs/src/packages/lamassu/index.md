---
description: An authorization gate that checks every row before your app sees it, with rules written as data, facts loaded in batches, a Postgres filter derived from the same rules, and verdicts that explain themselves.
---

# lamassu

<ProjectHeader />

An authorization gate that checks every row before your app sees it, with rules written as data, facts loaded in batches, a Postgres filter derived from the same rules, and verdicts that explain themselves.

Authorization decides what a signed-in caller may see or change (a user reading their workspace's documents, an agent acting for that user, a job sending them a digest). Most apps check it in the handler: load the document, then ask whether this user may see it. Each new endpoint, export or background job has to remember to ask, and the rules live in code that nothing else can read, so a page of fifty documents often costs fifty permission lookups.

Ideally every row would pass the same check on its way into the app, whatever query loaded it. The rules would be data, so a tool could list the facts they read, load those facts for a whole page at once, write the rules as SQL to find candidate rows, and say why a row was hidden.

`lamassu` is a library to do that. A policy names your resources, the views (groups of columns) a caller can ask for, and each view's allow and deny rules, in a small closed language. A gate is created per request for one principal, and every row the app reads goes through it.

```ts
import { buildPolicy, createGate, defineSchema } from 'lamassu';

const schema = defineSchema({
    subject: 'string',
    facts: { memberWorkspaces: 'set<string>' },
    resources: {
        document: {
            key: 'id',
            columns: { id: 'string', workspaceId: 'string', title: 'string', archived: 'boolean' },
            immutable: ['workspaceId'],
            views: { envelope: ['id', 'title'] },
        },
    },
});

const policy = buildPolicy(schema, {
    document: $ => ({
        views: {
            envelope: {
                allow: [$.rule('member', $.in($.col('workspaceId'), $.fact('memberWorkspaces')))],
                deny: [$.rule('archived', $.is($.col('archived')), { reason: 'archived' })],
            },
        },
    }),
});

// Per request
const gate = createGate(policy, {
    principal: { kind: 'user', id: 'ada' },
    now: Date.now(),
    audit: () => {},
    sources: { facts: { memberWorkspaces: () => ['w1'] }, resources: {} },
});

const { visible, deniedCount } = await gate.filter(
    'document',
    [
        { id: 'd1', workspaceId: 'w1', title: 'Roadmap', archived: false },
        { id: 'd2', workspaceId: 'w2', title: 'Minutes', archived: false },
    ],
    { views: ['envelope'] }
);
// visible: [{ id: 'd1', title: 'Roadmap', views: {} }], deniedCount: 1
```

**[Get started →](/packages/lamassu/getting-started)**

## Features

- Rules are plain data with a published JSON Schema. You write them with a typed builder, where a misspelled column or a comparison of a string with a timestamp is a compile error, or import them from a file.
- A deny rule always wins, whatever the order of the rules. A gate refuses to start without a source for any fact a deny rule reads, and a fact that is null or missing can only hide a row.
- Facts are loaded in a fixed order of tiers, one batch per fact across all the rows still undecided, so a page costs a handful of queries. A row decided by its own columns causes no lookup at all. See [Writing policies](/packages/lamassu/guides/policies).
- A call says what it expects: `filter` drops denied rows, `require` throws, `read` loads one row by key, and `fromKeys` reloads the rows a join or raw query returned, so one row's key can't carry another row's columns past the gate. See [Gating reads](/packages/lamassu/guides/reads).
- The same rules become a filter over your table, and `lamassu/postgres` writes it as parameterized SQL for any client or ORM. Where a rule can't be written as SQL, the filter is widened and says so, and the gate still decides every row. See [Scopes and Postgres](/packages/lamassu/guides/scopes).
- Pages and counts walk candidate rows with sealed cursors, in any order of the columns a caller may read. See [Pages and counts](/packages/lamassu/guides/pages).
- Writes are decided before they happen, on exactly the columns they change, then applied by your own code, and what it reports writing is checked against what was approved. See [Writes and appliers](/packages/lamassu/guides/writes).
- Principals cover users, agents acting for a user within a scope, services acting about a user, and audited services with no user. See [Principals and services](/packages/lamassu/guides/principals).
- `explain` returns a verdict for every row and view: the deciding rule, the tier it was decided in, each rule's outcome, and reason codes safe to show the user. See [Explain and audit](/packages/lamassu/guides/explain-and-audit).
- `lamassu/testing` checks a data layer against the policy: candidate queries, counts, relational loaders, a reference model, and a who-can-see-what report to commit. See [Testing policies](/packages/lamassu/guides/testing).

It follows a language-neutral [specification](https://github.com/JacobLey/leyman/blob/main/tools/lamassu/ts/SPEC.md), version 0.2, with shared test vectors. A [Go implementation](/packages/lamassu/guides/go) passes the same vectors, and isn't released yet. lamassu is ESM only, for Node.js 22.12 or later, with no dependencies.

Don't use it for rules that need unbounded recursion or a graph search. A hierarchy (an org's parent orgs, a folder's parent folders) is a fact your loader computes, from a closure table or one recursive query.

## Compared to

Rules compiled into an ORM's `WHERE` clause (a Prisma extension, ZenStack) cover the queries the ORM builds, so a raw report or search query has to step outside them (ZenStack v3 refuses raw SQL through its policy client), and they can only say what the ORM's filters can. Policy engines such as Cedar, OPA or Cerbos decide well, but leave loading the facts they read to the caller. A Zanzibar-style service (SpiceDB, OpenFGA) keeps relationships in a store of its own, which the app has to keep in step with its database. Postgres row-level security covers raw SQL too, but its policies are per command and role, the table's owner skips them unless the table forces them, and a condition in your own query whose operator isn't leakproof (full-text search, `LIKE`) can't use an index before the policy runs. [Why lamassu](/packages/lamassu/why) has the full comparison. lamassu sits between your app and your ORM or driver: it owns no connection, checks rows from any query after they are read, and decides writes before your code makes them.

## Related

<ProjectRelated />
