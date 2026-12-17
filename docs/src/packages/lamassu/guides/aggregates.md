---
description: Counts, sums and other aggregates with lamassu. What countVisible and countExact count, why a sum over a scope leaks unless the scope is exact and the column is one the caller may read, and what unsafeUncheckedAggregate is for.
---

# Aggregates beyond a count

An aggregate (a count, a sum of sizes, an average age) is a fact about many rows at once, and the gate decides one row at a time. An aggregate that includes a row the caller may not see tells them something about that row, even when the row itself never reaches them. "41 documents" next to a list of 40 says a hidden document exists, and a total of storage used says how big the hidden ones are.

lamassu has three calls for aggregates, from safest to least safe, and the same choices carry over to aggregates it has no call for.

## Counts

`gate.countVisible` walks candidates as `page` does, decides every one, and counts what the gate allows. It is always right, and costs what listing every row costs. Like a page, it stops after `maxFetches` batches, and its `nextCursor` goes on from there.

`gate.countExact` hands the scope to your `count` (a translator's `count` query) and returns its answer without deciding any row. It is only allowed where the policy makes the scope exact for the principal's kind, so the query selects exactly the rows the gate would allow, and it throws `LamassuUsageError` otherwise. Whether a scope is exact is judged from the policy alone, never from the request's facts, so an endpoint that counts works for every principal of a kind or for none. See [Pages and counts](/packages/lamassu/guides/pages).

## Why a sum over a scope can leak

A scope is always a superset of what the gate allows. Where a rule can't be written as a filter (a code rule, a fact with no relation, a delegation under a `not`), the scope is widened to true there, and the rows it then lets through are handed to the gate, which drops the ones it denies. A `SUM` over that scope has nobody to drop them: it adds the hidden rows' values in. So a sum, an average or a maximum over a scope is right only when the scope is exact.

An exact scope isn't enough on its own either. A scope selects rows, and views select columns. A sum of a column that isn't in any view the caller holds tells them about a column they can't read on rows they can see. Sum only columns of the views the scope was derived for.

## Summing in the app

The safe way is to sum what the gate returns. A walk with `page` gives every visible row with the columns of its views, and the app adds them up:

```ts
import type { CandidateFetcher, Gate, TypesOfPolicy } from 'lamassu';
import { buildPolicy, defineSchema } from 'lamassu';
const schema = defineSchema({
    subject: 'string',
    facts: { memberWorkspaces: 'set<string>' },
    resources: {
        document: {
            key: 'id',
            columns: { id: 'string', workspaceId: 'string', sizeBytes: 'integer' },
            immutable: ['workspaceId'],
            views: { envelope: ['id', 'sizeBytes'] },
        },
    },
});
const policy = buildPolicy(schema, {
    document: $ => ({
        views: { envelope: { allow: [$.rule('member', $.in($.col('workspaceId'), $.fact('memberWorkspaces')))] } },
    }),
});
type Types = TypesOfPolicy<typeof policy>;
declare const gate: Gate<Types>;
declare const fetchDocuments: CandidateFetcher<Types, 'document'>;
// ---cut---
const sumFrom = async (after: { readonly id: string } | null): Promise<number> => {
    const { visible, nextCursor } = await gate.page('document', {
        views: ['envelope'],
        fetch: fetchDocuments,
        // The cursor never leaves this code, so it needs no seal
        cursor: 'unsafePlain',
        after,
        limit: 500,
        maxFetches: 10,
    });
    const sum = visible.reduce((total, row) => total + Number(row.sizeBytes), 0);
    return nextCursor === null ? sum : sum + (await sumFrom(nextCursor));
};

const total = await sumFrom(null);
```

It reads every candidate the fetcher returns, so it suits a few thousand rows, or a total computed in the background and kept.

## Aggregating in SQL over an exact scope

For more rows, the aggregate has to run in the database, over the translator's `where`. Do it only where the scope is exact, and decide that as `countExact` does: from the policy, for the principal's kind, once at startup, so it never depends on who is asking. `describePolicy` reports each view's exactness per kind, `user` (for users and delegated principals), `service` and `unboundedService`:

```ts
import { describePolicy, type Principal } from 'lamassu';
import { buildPolicy, defineSchema } from 'lamassu';
const schema = defineSchema({
    subject: 'string',
    facts: { memberWorkspaces: 'set<string>' },
    resources: {
        document: {
            key: 'id',
            columns: { id: 'string', workspaceId: 'string', sizeBytes: 'integer' },
            immutable: ['workspaceId'],
            views: { envelope: ['id', 'sizeBytes'] },
        },
    },
});
const policy = buildPolicy(schema, {
    document: $ => ({
        views: { envelope: { allow: [$.rule('member', $.in($.col('workspaceId'), $.fact('memberWorkspaces')))] } },
    }),
});
// ---cut---
const { scope } = describePolicy(policy).resources.document.views.envelope;

const kindOf = (principal: Principal) =>
    principal.kind === 'service'
        ? 'service'
        : principal.kind === 'unbounded-service'
          ? 'unboundedService'
          : 'user';

// At startup: the endpoint that sums is only offered where it can be exact
export const canSum = (principal: Principal): boolean => scope[kindOf(principal)].exact;
```

Then run the query through `gate.unsafeUncheckedAggregate`. It calls your function and returns what it returns, after writing an entry with your reason to the audit sink, so every aggregate the gate didn't check row by row is on record:

```ts
import type { Gate, TypesOfPolicy } from 'lamassu';
import { createPostgresTranslator } from 'lamassu/postgres';
import { buildPolicy, defineSchema } from 'lamassu';
const schema = defineSchema({
    subject: 'string',
    facts: { memberWorkspaces: 'set<string>' },
    resources: {
        document: {
            key: 'id',
            columns: { id: 'string', workspaceId: 'string', sizeBytes: 'integer' },
            immutable: ['workspaceId'],
            views: { envelope: ['id', 'sizeBytes'] },
        },
    },
});
const policy = buildPolicy(schema, {
    document: $ => ({
        views: { envelope: { allow: [$.rule('member', $.in($.col('workspaceId'), $.fact('memberWorkspaces')))] } },
    }),
});
declare const gate: Gate<TypesOfPolicy<typeof policy>>;
declare const query: <Row>(text: string, values: readonly unknown[]) => Promise<Row[]>;
const translator = createPostgresTranslator(policy, {
    document: { table: 'documents', columns: { workspaceId: 'workspace_id', sizeBytes: 'size_bytes' } },
});
// ---cut---
const scope = await gate.scope('document', { views: ['envelope'] });
const inScope = translator.where(scope, { alias: 'd' });

const total = await gate.unsafeUncheckedAggregate(
    'document',
    { reason: 'storage used by the visible documents, over an exact scope' },
    async () => {
        const [row] = await query<{ total: string }>(
            `SELECT coalesce(sum(d.size_bytes), 0) AS total FROM documents d WHERE ${inScope.text}`,
            inScope.values
        );
        return Number(row?.total ?? 0);
    }
);
```

`sizeBytes` is a column of `envelope`, the view the scope was derived for. The test kit's [`checkExactCount`](/packages/lamassu/guides/testing) checks a count against the gate; check a sum the same way in a test, against the sum of what `filter` returns for the same rows.

## Totals across everyone

Some aggregates aren't about what the caller may see at all: the number of documents in the whole system on an admin dashboard, or each workspace's storage for billing. No scope describes them, and the gate can't check them row by row. That is what `unsafeUncheckedAggregate` is for: a fixed query, with a reason in the audit sink.

```ts
import type { Gate, TypesOfPolicy } from 'lamassu';
import { buildPolicy, defineSchema } from 'lamassu';
const schema = defineSchema({
    subject: 'string',
    resources: {
        document: { key: 'id', columns: { id: 'string', workspaceId: 'string' }, views: { envelope: ['id'] } },
    },
});
const policy = buildPolicy(schema, { document: $ => ({ views: { envelope: { allow: [] } } }) });
declare const gate: Gate<TypesOfPolicy<typeof policy>>;
declare const query: <Row>(text: string, values: readonly unknown[]) => Promise<Row[]>;
// ---cut---
const documents = await gate.unsafeUncheckedAggregate(
    'document',
    { reason: 'admin dashboard: documents in the system' },
    async () => {
        const [row] = await query<{ count: string }>('SELECT count(*) AS count FROM documents', []);
        return Number(row?.count ?? 0);
    }
);
```

Keep such a total away from lists of the rows it counts, or the difference is what the caller learns. The `unsafe` in the name is there so a reviewer, or a lint rule on the name, finds each one.

## See also

- [Pages and counts](/packages/lamassu/guides/pages): `countVisible`, `countExact` and cursors.
- [Scopes and Postgres](/packages/lamassu/guides/scopes): what makes a scope exact, and what exactness assumes.
- [Explain and audit](/packages/lamassu/guides/explain-and-audit): the audit sink's entries.
