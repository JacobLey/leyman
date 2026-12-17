---
description: Turn a lamassu policy into a filter over your table with gate.scope, and write it as parameterized Postgres SQL with lamassu/postgres, including relational facts, exact and widened scopes, timestamptz columns and the shape option.
---

# Scopes and Postgres

Checking rows one at a time is fine for the rows a page shows. Finding them is another matter: a user who may see 60 documents out of 250,000 shouldn't make the app read 250,000 rows to find them. For that the policy has to become a query, the same decision written as a `WHERE` clause, so the database returns only rows the gate would allow.

`gate.scope(resource, { views })` derives that filter for the gate's principal, as plain data. `lamassu/postgres` writes a scope as parameterized SQL, for any client or ORM that can run a raw query. The gate still decides every row the query returns, so the SQL only makes a list fast; it is never what keeps a row hidden.

## What can become a query

A rule can only become a query if everything it reads is in the database. Columns are. Viewer facts are known before the query runs, so they become parameters. A row fact is in the database once you say which table it comes from, with a `relation`:

```ts
import { defineSchema } from 'lamassu';

const schema = defineSchema({
    subject: 'string',
    facts: { memberWorkspaces: 'set<string>', adminOrgs: 'set<string>' },
    resources: {
        document: {
            key: 'id',
            columns: { id: 'string', workspaceId: 'string', orgId: 'string', title: 'string', createdAt: 'timestamp' },
            immutable: ['workspaceId', 'orgId', 'createdAt'],
            facts: {
                // The document's org and every org above it, from a closure table
                orgAncestors: { key: 'orgId', type: 'set<string>', relation: 'key' },
                // The subject's share of the document, if any
                share: {
                    key: 'id',
                    type: { fields: { expiresAt: 'timestamp?' }, nullable: true },
                    relation: 'keyAndSubject',
                },
                legalHold: { key: 'id', type: 'boolean', relation: 'key' },
            },
            views: { envelope: ['id', 'title', 'createdAt'] },
        },
    },
});
```

`relation: 'key'` reads the fact from a table matched on the fact's key columns; `'keyAndSubject'` matches on the subject too. A relational fact is a set (the elements of the matching rows), a nullable record (the one matching row) or a boolean (whether a row matches). Your loader must answer the way the table would, and `checkRelation` from the [test kit](/packages/lamassu/guides/testing) checks that it does.

A hierarchy is a set fact read from a closure table: a row for each org with every org above it, itself included. "An admin of the document's org or any org above it" is then `$.intersects($.fact('orgAncestors'), $.fact('adminOrgs'))`, which the translator writes as one indexed subquery. A loader that walked the tree with a recursive query would work for the gate, but with no table to read, the translator couldn't write the rule.

## Exact and widened scopes

A scope is always a superset of what the gate allows. Where a rule can't be written as a filter, the scope is widened there to true, and says where and why:

| Widened because   | The rule                                            |
| ----------------- | --------------------------------------------------- |
| `code`            | runs a code rule                                    |
| `opaque-fact`     | reads a row fact that declares no relation          |
| `two-row-facts`   | compares two row facts, or one set fact with itself |
| `negated-visible` | delegates under a `not` (or in a deny rule)         |

A scope with nothing widened is **exact**: its query selects exactly the rows the gate allows. A widened scope selects more, and the gate drops the rest, so a page may need more than one fetch. `describePolicy(policy)` reports, for each rule and each view and kind of principal, whether its scope is exact, so you can see a widening when you write the rule rather than when a page gets slow.

## Binding the tables

`createPostgresTranslator(policy, bindings)` takes, for each resource whose scopes you translate, its table, the column holding each of its columns (a column not listed has its own name), and the table of each relational fact:

```ts
import { buildPolicy, defineSchema } from 'lamassu';
import { createPostgresTranslator } from 'lamassu/postgres';

const schema = defineSchema({
    subject: 'string',
    facts: { memberWorkspaces: 'set<string>', adminOrgs: 'set<string>' },
    resources: {
        document: {
            key: 'id',
            columns: { id: 'string', workspaceId: 'string', orgId: 'string', title: 'string', createdAt: 'timestamp' },
            immutable: ['workspaceId', 'orgId', 'createdAt'],
            facts: {
                orgAncestors: { key: 'orgId', type: 'set<string>', relation: 'key' },
                share: {
                    key: 'id',
                    type: { fields: { expiresAt: 'timestamp?' }, nullable: true },
                    relation: 'keyAndSubject',
                },
                legalHold: { key: 'id', type: 'boolean', relation: 'key' },
            },
            views: { envelope: ['id', 'title', 'createdAt'] },
        },
    },
});
const policy = buildPolicy(schema, {
    document: $ => {
        const expiresAt = $.field('share', 'expiresAt');
        return {
            views: {
                envelope: {
                    allow: [
                        $.rule('member', $.in($.col('workspaceId'), $.fact('memberWorkspaces'))),
                        $.rule('orgAdmin', $.intersects($.fact('orgAncestors'), $.fact('adminOrgs'))),
                        $.rule(
                            'shared',
                            $.and(
                                $.not($.isNull($.fact('share'))),
                                $.or($.isNull(expiresAt), $.gt(expiresAt, $.now()))
                            )
                        ),
                    ],
                    deny: [$.rule('legalHold', $.is($.fact('legalHold')), { reason: 'legal-hold' })],
                },
            },
        };
    },
});
// ---cut---
const translator = createPostgresTranslator(policy, {
    document: {
        table: 'documents',
        columns: {
            workspaceId: 'workspace_id',
            orgId: 'org_id',
            // timestamptz in the database, epoch milliseconds in the policy
            createdAt: { column: 'created_at', as: 'timestamptz' },
        },
        facts: {
            orgAncestors: { table: 'org_closure', key: { orgId: 'descendant_id' }, element: 'ancestor_id' },
            share: {
                table: 'doc_shares',
                key: { id: 'document_id' },
                subject: 'user_id',
                fields: { expiresAt: { column: 'expires_at', as: 'timestamptz' } },
            },
            legalHold: { table: 'legal_holds', key: { id: 'document_id' } },
        },
    },
});
```

Bindings that name a column, fact or resource the policy doesn't have throw `LamassuUsageError` when the translator is made, and a scope that reads a table you didn't bind throws when it is translated. Every name is quoted, so it is read exactly as written. A binding may name a database view instead of a table; [Group shares](/packages/lamassu/guides/group-shares) uses one.

## Running the SQL

The translator never touches a connection. Each method returns `{ text, values, strings }`: the SQL with `$1`, `$2`... placeholders, their values, and the SQL around the placeholders for a query builder that numbers its own parameters.

- `page(scope, { limit, after, order })` selects a page of candidate rows, every column under its policy name, ordered and starting after the position of the last row of the page before. It writes one `SELECT` per allow rule, merged by `UNION`, so each can use its own index. A fetcher can run it as it is; see [Pages and counts](/packages/lamassu/guides/pages).
- `where(scope, { alias, firstParameter, shape })` is the filter alone, for a query of your own. `alias` is the table's alias in your query (`t` by default), and `firstParameter` numbers the placeholders after your own.
- `count(scope)` counts the rows, as a `bigint` column named `count`, for [`countExact`](/packages/lamassu/guides/pages#counting).

```ts
import type { Gate, Scope, TypesOfPolicy } from 'lamassu';
import type { PostgresTranslator } from 'lamassu/postgres';
import { buildPolicy, defineSchema, unchecked } from 'lamassu';

const policy = buildPolicy(
    defineSchema({
        subject: 'string',
        resources: {
            document: {
                key: 'id',
                columns: { id: 'string', workspaceId: 'string', title: 'string' },
                views: { envelope: ['id', 'title'] },
            },
        },
    }),
    { document: $ => ({ views: { envelope: { allow: [] } } }) }
);
declare const gate: Gate<TypesOfPolicy<typeof policy>>;
declare const translator: PostgresTranslator;
declare const query: (text: string, values: readonly unknown[]) => Promise<{ id: string; workspaceId: string; title: string }[]>;
declare const search: string;
// ---cut---
const scope = await gate.scope('document', { views: ['envelope'] });

// A query of your own: its own parameter first, the scope's after it
const inScope = translator.where(scope, { alias: 'd', firstParameter: 2 });
const rows = await query(
    `SELECT d.id, d.workspace_id AS "workspaceId", d.title FROM documents d WHERE d.title ILIKE $1 AND ${inScope.text} ORDER BY d.title LIMIT 50`,
    [`%${search}%`, ...inScope.values]
);
const { visible } = await gate.filter('document', unchecked(rows), { views: ['envelope'] });
```

A query of your own over the resource's own table, returning every column the rules read, goes to `filter`. A query that joins other tables returns only keys, for `fromKeys` (see [Gating reads](/packages/lamassu/guides/reads)).

### Query builders

A query builder such as Drizzle's `sql` or Kysely's numbers the parameters of the whole query itself, so a fragment can't keep its own `$n`. Rebuild it from `strings` and `values` instead, a raw string for each of `strings` and a parameter for each value between them. Don't split `text` on `$n`: `$` is a legal character in a Postgres identifier, so a column named `workspace$2` would read as a placeholder. The [documents demo](https://github.com/JacobLey/leyman/blob/main/demos/lamassu-documents/src/data/drizzle.ts) does this for Drizzle.

### `shape`

A set of values, such as the workspaces a user belongs to, is always one array parameter (`x = ANY($1)`), so the statement's text doesn't change with the set's size. `where`'s `shape` option is about something else: a test against a subquery that doesn't read the outer row, as a relational fact or a delegation makes. `'in'`, the default, writes `x IN (SELECT ...)`, which Postgres can plan as a semi-join, the better choice when the subquery returns many rows. `'any'` writes `x = ANY(ARRAY(SELECT ...))`, which runs the subquery once into an array and then looks `x` up by its index, the better choice when the subquery returns a few rows and the table is large. Both select the same rows, so check the plan on your data. `page` and `count` always write `'in'`.

## Time columns

A policy's `timestamp` is epoch milliseconds, so a column of them can be a `bigint`. A `timestamptz` column holds microseconds, and the gate reads one (as `pg` parses it into a `Date`) as the floor of its milliseconds. Bind such a column as `{ column, as: 'timestamptz' }`, in a resource's `columns` or a record fact's `fields`, and the translator compares it as that floor too, so the query and the gate agree on a share that expires within the same millisecond as `now`.

The translator rewrites the other side of each comparison, never the column: `expires_at > $1` becomes `expires_at >= to_timestamp($1 / 1000.0)` with `now + 1` sent as `$1`, so an index on `expires_at` still serves it. A key column can't be bound as a time, since keys are matched with `=`.

A page ordered by such a column orders by its millisecond, `date_trunc('milliseconds', created_at, 'UTC')`, because a cursor holds milliseconds, and rows within one millisecond would otherwise come in another order than their cursors. A plain index on `created_at` can't serve that order. Index the expression, then the key:

```sql
CREATE INDEX ON documents (date_trunc('milliseconds', created_at, 'UTC') DESC, id);
```

## What the database must agree on

The SQL means what the scope means, `NULL`s included, but only if the database compares values as the gate does. Two things the gate can't check are yours to keep:

- Strings compare by code unit. A column of `char(n)` (which ignores trailing spaces), `citext`, or a nondeterministic collation matches rows the gate doesn't, so keep compared columns `text` or `varchar` with a deterministic collation. The same goes for types that compare strings the gate holds as different: a `uuid` matches `'A0EE…'` and `'a0ee…'` alike, a `numeric` matches `'1.0'` and `'1'`, and an enum compares by declaration order under `<`. Hand the gate such values as the database writes them back (a `uuid` in lower case), or compare them only with `eq` on values that came from the database.
- A table behind a record or boolean fact holds at most one row per key (and subject). Give it a unique constraint. With two rows, the loader and the query could each pick a different one, and `checkRelation` flags such duplicates in the rows a test seeds.

`checkCandidates` and `checkExactCount` from the [test kit](/packages/lamassu/guides/testing) hold your queries to the gate on real data, which is how a mismatch here shows up. The full SQL for each part of a scope is in the [Postgres translator reference](/packages/lamassu/reference/postgres).
