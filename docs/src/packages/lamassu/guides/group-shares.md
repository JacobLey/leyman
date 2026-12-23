---
description: Sharing documents with groups of users in lamassu. A database view joins group shares with group membership into rows keyed by document and user, read as a keyAndSubject relation, so the rule stays exact in SQL.
---

# Group shares

A document shared with a group (a team, a mailing list, everyone in a project) is visible to each member of that group. Two tables hold that: the shares, one row per document and group, and the memberships, one row per group and user. Whether a user may see a document depends on both.

A relational fact is matched on its key columns (`relation: 'key'`), or on its key columns and the subject (`relation: 'keyAndSubject'`). There is no third mode for "matched through another table". Instead, a database view joins the two tables into rows keyed by document and user, and the fact reads that view as a `keyAndSubject` relation. The loader and the translator both read the view, so they agree, and the scope stays exact.

## The view

Each row is one user's access to one document through one group, with the views that share grants:

```sql
CREATE VIEW document_group_views AS
SELECT s.document_id, m.user_id, v.view
  FROM group_shares s
  JOIN group_members m ON m.group_id = s.group_id
 CROSS JOIN LATERAL unnest(s.views) AS v(view);

-- A user's groups, and the documents shared with each
CREATE INDEX ON group_members (user_id, group_id);
CREATE INDEX ON group_shares (group_id, document_id);
```

## The fact

The fact is a set of the views granted, matched on the document's key and the subject:

```ts
import { buildPolicy, defineSchema } from 'lamassu';
import { createPostgresTranslator } from 'lamassu/postgres';

const schema = defineSchema({
    subject: 'string',
    facts: { memberWorkspaces: 'set<string>' },
    resources: {
        document: {
            key: 'id',
            columns: { id: 'string', workspaceId: 'string', title: 'string' },
            immutable: ['workspaceId'],
            facts: {
                // The views shared with the subject through any of their groups
                groupViews: { key: 'id', type: 'set<string>', relation: 'keyAndSubject' },
            },
            views: { envelope: ['id', 'title'] },
        },
    },
});

export const policy = buildPolicy(schema, {
    document: $ => ({
        views: {
            envelope: {
                allow: [
                    $.rule('member', $.in($.col('workspaceId'), $.fact('memberWorkspaces'))),
                    $.rule('groupShare', $.in('envelope', $.fact('groupViews'))),
                ],
            },
        },
    }),
});

export const translator = createPostgresTranslator(policy, {
    document: {
        table: 'documents',
        columns: { workspaceId: 'workspace_id' },
        facts: {
            // A view is bound like a table
            groupViews: {
                table: 'document_group_views',
                key: { id: 'document_id' },
                subject: 'user_id',
                element: 'view',
            },
        },
    },
});
```

A set fact is the elements of every matching row, and duplicates are ignored, so a user who reaches a document through two groups has two rows for it in the view and one set. The translator writes the rule as a subquery of the view:

```sql
t."id" IN (SELECT t_1."document_id" FROM "document_group_views" t_1
            WHERE (t_1."user_id" = $1 AND t_1."view" = $2))
```

Postgres inlines the view into that subquery, so it is planned as a join of the two tables.

The loader answers what the view holds for each key, matched on the subject the gate gives it:

```ts
import type { RowFactLoader, TypesOfPolicy } from 'lamassu';
import { buildPolicy, defineSchema } from 'lamassu';
const schema = defineSchema({
    subject: 'string',
    resources: {
        document: {
            key: 'id',
            columns: { id: 'string', title: 'string' },
            facts: { groupViews: { key: 'id', type: 'set<string>', relation: 'keyAndSubject' } },
            views: { envelope: ['id', 'title'] },
        },
    },
});
const policy = buildPolicy(schema, {
    document: $ => ({ views: { envelope: { allow: [$.rule('groupShare', $.in('envelope', $.fact('groupViews')))] } } }),
});
declare const query: <Row>(text: string, values: readonly unknown[]) => Promise<Row[]>;
// ---cut---
type Types = TypesOfPolicy<typeof policy>;

const groupViews: RowFactLoader<Types, 'document', 'groupViews'> = async (keys, { subject }) => {
    const rows = await query<{ id: string; views: string[] }>(
        `SELECT document_id AS id, array_agg(view) AS views
           FROM document_group_views
          WHERE user_id = $1 AND document_id = ANY($2)
          GROUP BY document_id`,
        [subject, keys.map(key => key.id)]
    );
    const byId = new Map(rows.map(row => [row.id, row.views]));
    // Each answer names its key; a key with no row is the empty set
    return keys.map(key => ({ key, value: byId.get(key.id) ?? [] }));
};
```

The gate never asks this loader when there is no subject (an unbounded service): a `keyAndSubject` fact then matches no row, and has its empty value. [`checkRelation`](/packages/lamassu/guides/testing) checks a loader like this one against rows of the view seeded in a test.

## A boolean or a record instead of a set

A `boolean` fact (whether some row matches) or a record fact (the one matching row's fields) reads at most one row per key and subject. A user in two groups that share the same document has two rows in the view above, and then the loader and the translator's query may each read a different one. For such a fact, write the view so it has one row per pair:

```sql
CREATE VIEW document_group_readers AS
SELECT DISTINCT s.document_id, m.user_id
  FROM group_shares s
  JOIN group_members m ON m.group_id = s.group_id;
```

A view can't have a unique constraint, so `checkRelation` is what catches a second row for one pair: it fails for a record or boolean fact with two rows for one key.

A share that expires is where this matters. A set holds only its elements, so it can't carry each share's expiry. A record can, but only one per pair, and two groups sharing a document until different dates would need two. Either keep expiry out of group shares and remove a share when it ends, or keep the expiry on a table of shares to users, where each pair has one row. Don't filter expired shares in the view with `now()`: the rule's `now` is the gate's, fixed per request, and the database's clock would judge some rows differently.

## When users belong to few groups

When each user belongs to a handful of groups, there is a simpler way: load the user's groups once per request as a viewer fact, and compare them with the groups a document is shared with, a set fact read from the shares table on the document's key alone:

```ts
import { buildPolicy, defineSchema } from 'lamassu';
// ---cut---
const schema = defineSchema({
    subject: 'string',
    facts: { myGroups: 'set<string>' },
    resources: {
        document: {
            key: 'id',
            columns: { id: 'string', title: 'string' },
            facts: { sharedGroups: { key: 'id', type: 'set<string>', relation: 'key' } },
            views: { envelope: ['id', 'title'] },
        },
    },
});

export const policy = buildPolicy(schema, {
    document: $ => ({
        views: {
            envelope: {
                allow: [$.rule('groupShare', $.intersects($.fact('sharedGroups'), $.fact('myGroups')))],
            },
        },
    }),
});
```

This needs no view, and is exact as well: the translator writes `id IN (SELECT document_id FROM group_shares WHERE group_id = ANY($1))`, with the user's groups as one parameter. It is how the [documents demo](https://github.com/JacobLey/leyman/tree/main/demos/lamassu-documents) checks admins of an org or of any org above it. The cost is the viewer fact: it holds every group of the user, and is loaded on every request that reads the rule, so a user in thousands of groups is better served by the view. A share that grants some views and not others needs a fact per view here, such as one read from a view of the shares that grant the envelope.

## See also

- [Scopes and Postgres](/packages/lamassu/guides/scopes): relations, bindings and what an exact scope assumes.
- [Writing policies](/packages/lamassu/guides/policies): viewer facts and row facts.
- [Links and anonymous callers](/packages/lamassu/guides/links): sharing with whoever holds a link.
