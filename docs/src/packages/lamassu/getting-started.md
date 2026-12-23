---
description: Install lamassu, write a policy with one resource, create a gate for a request, and filter rows through it.
---

# Getting started

## Install

::: code-group

```sh [npm]
npm i lamassu
```

```sh [pnpm]
pnpm add lamassu
```

```sh [yarn]
yarn add lamassu
```

:::

::: tip
lamassu is ESM only, for Node.js 22.12 or later, and has no dependencies. The Postgres translator is imported from `lamassu/postgres` and the test kit from `lamassu/testing`. `fast-check` is an optional peer dependency, needed only for `lamassu/testing/arbitrary`.
:::

The package ships a skill for coding agents, `skills/lamassu/SKILL.md`: which gate call takes rows from where, what a loader, fetcher and applier must get right, and how tests hold a data layer to the policy. pnpm (12.11 or later) links it into your agent's skills once you approve it: `pnpm approve`, or `lamassu: { skills: true }` under `permissions` in `pnpm-workspace.yaml`.

## Declare the schema

A schema says what the rules can read. Here the subject (the user whose rights apply) is a string id, there is one viewer fact (a fact about the request: the workspaces the user belongs to), and one resource, a document, with its key, its typed columns, the columns that never change once a row exists, and one view:

```ts
import { defineSchema } from 'lamassu';

const schema = defineSchema({
    subject: 'string',
    facts: { memberWorkspaces: 'set<string>' },
    resources: {
        document: {
            key: 'id',
            columns: { id: 'string', workspaceId: 'string', title: 'string', createdBy: 'string' },
            immutable: ['workspaceId', 'createdBy'],
            views: { envelope: ['id', 'title'] },
        },
    },
});
```

A view is a set of columns a caller can ask for, and always includes the key. Permission is decided per view, so a document's title and its body can have different rules. Declaring `immutable` columns is optional, but rules that read only them stay correct on a stale copy of the row (see [Search copies](/packages/lamassu/guides/search)), and your datastore has to keep them unchanged.

## Write the rules

`buildPolicy` takes a function per resource. It gets a kit, `$`, whose functions only accept the names the schema declares, and returns each view's rules:

```ts
import { buildPolicy, defineSchema } from 'lamassu';

const schema = defineSchema({
    subject: 'string',
    facts: { memberWorkspaces: 'set<string>' },
    resources: {
        document: {
            key: 'id',
            columns: { id: 'string', workspaceId: 'string', title: 'string', createdBy: 'string' },
            immutable: ['workspaceId', 'createdBy'],
            views: { envelope: ['id', 'title'] },
        },
    },
});
// ---cut---
const policy = buildPolicy(schema, {
    document: $ => ({
        views: {
            envelope: {
                allow: [
                    $.rule('author', $.eq($.col('createdBy'), $.subject())),
                    $.rule('member', $.in($.col('workspaceId'), $.fact('memberWorkspaces'))),
                ],
            },
        },
    }),
});
```

A row is allowed a view when one of its allow rules holds and none of its deny rules does. This view has no deny rules; [Writing policies](/packages/lamassu/guides/policies) adds some. A misspelled column, fact or key (`denies` for `deny`), or a comparison of values of different types, is a compile error here, and `buildPolicy` checks the policy again when it runs, throwing `LamassuPolicyError` with a JSON pointer to the mistake.

## Create a gate and filter rows

A gate is made per request, for one principal and one point in time. Its `sources` are your loaders: here the one viewer fact, which a real app would read from its memberships table:

```ts
import { buildPolicy, createGate, defineSchema } from 'lamassu';

const schema = defineSchema({
    subject: 'string',
    facts: { memberWorkspaces: 'set<string>' },
    resources: {
        document: {
            key: 'id',
            columns: { id: 'string', workspaceId: 'string', title: 'string', createdBy: 'string' },
            immutable: ['workspaceId', 'createdBy'],
            views: { envelope: ['id', 'title'] },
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
            },
        },
    }),
});
declare const membershipsOf: (userId: string) => Promise<string[]>;
// ---cut---
const gate = createGate(policy, {
    principal: { kind: 'user', id: 'ada' },
    now: Date.now(),
    audit: entry => {
        console.log(entry);
    },
    sources: {
        facts: {
            memberWorkspaces: async ({ subject }) => (subject === null ? [] : membershipsOf(subject)),
        },
        // Row loaders and row fact loaders, by resource: none needed yet
        resources: {},
    },
});

const { visible, deniedCount } = await gate.filter(
    'document',
    [
        { id: 'd1', workspaceId: 'w1', title: 'Roadmap', createdBy: 'bob' },
        { id: 'd2', workspaceId: 'w2', title: 'Minutes', createdBy: 'ada' },
        { id: 'd3', workspaceId: 'w2', title: 'Budget', createdBy: 'bob' },
    ],
    { views: ['envelope'] }
);
```

If ada belongs to workspace `w1`, `visible` holds `d1` (she is a member) and `d2` (she wrote it), each with only the envelope's columns, `id` and `title`, and `deniedCount` is 1. `d2` is decided by its own columns, so the gate didn't need the memberships for it; it loaded them once, for the other two rows.

- `now` is the time every rule compares with, fixed for the gate, in milliseconds since the epoch. Rules never read a clock.
- `audit` receives the calls worth recording: bypasses, unchecked aggregates, raw writes, code rules that ran, and gates made for an unbounded service. It is required. See [Explain and audit](/packages/lamassu/guides/explain-and-audit).
- Every loader gets `{ subject, now }`. The subject is `null` only for an unbounded service, which acts for no user.
- A gate remembers every fact and row it loads, so make a new one per request (and after each write).

## Next steps

- [Writing policies](/packages/lamassu/guides/policies): deny rules, row facts, null handling, and delegation with `visible`.
- [Gating reads](/packages/lamassu/guides/reads): `filter`, `require`, `read`, `fromKeys` and `fromCopies`, and which takes rows from where.
- [Scopes and Postgres](/packages/lamassu/guides/scopes): turn the same rules into a `WHERE` clause.
- [Pages and counts](/packages/lamassu/guides/pages): list rows a page at a time, with sealed cursors.
- [Writes and appliers](/packages/lamassu/guides/writes): decide a write before your code makes it.
- [Testing policies](/packages/lamassu/guides/testing): hold your loaders and queries to the policy.
- [Policy language](/packages/lamassu/reference/policy-language) and [Gate API](/packages/lamassu/reference/gate): every rule form, method and option.
- The [documents demo](https://github.com/JacobLey/leyman/tree/main/demos/lamassu-documents): a full data layer on Postgres, with pg and Drizzle.
