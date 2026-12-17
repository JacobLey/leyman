---
description: createPostgresTranslator from lamassu/postgres, its bindings, where, page and count, the SQL each scope node becomes, time columns, and what the database must agree with the gate on.
---

# Postgres translator

`lamassu/postgres` writes a [scope](/packages/lamassu/guides/scopes) as parameterized Postgres SQL, for any client or ORM that can run a raw query. It has no dependencies and never touches a connection: each method returns a query for you to run. Section 13 of the [specification](https://github.com/JacobLey/leyman/blob/main/tools/lamassu/ts/SPEC.md) defines what the SQL means.

## `createPostgresTranslator(policy, bindings)`

Returns a translator for the policy's scopes. It throws [`LamassuUsageError`](/packages/lamassu/reference/errors#lamassuusageerror) when a binding names a resource, column, fact or field the policy doesn't have, binds a fact that declares no relation, misses a column a relation needs, or isn't a name. A scope that reads a resource or relation the bindings don't cover fails when it is translated, with the same error.

```ts
import { buildPolicy, defineSchema, type TypesOfPolicy } from 'lamassu';

const policy = buildPolicy(
    defineSchema({
        subject: 'string',
        resources: {
            document: {
                key: 'id',
                columns: { id: 'string', folderId: 'string', title: 'string', createdAt: 'timestamp' },
                immutable: ['createdAt'],
                facts: {
                    share: {
                        key: 'id',
                        type: { fields: { expiresAt: 'timestamp?' }, nullable: true },
                        relation: 'keyAndSubject',
                    },
                },
                views: { envelope: ['id', 'title', 'createdAt'] },
            },
        },
    }),
    {
        document: $ => ({
            views: {
                envelope: {
                    allow: [
                        $.rule(
                            'shared',
                            $.and(
                                $.not($.isNull($.fact('share'))),
                                $.or(
                                    $.isNull($.field('share', 'expiresAt')),
                                    $.gt($.field('share', 'expiresAt'), $.now())
                                )
                            )
                        ),
                    ],
                },
            },
        }),
    }
);
// ---cut---
import { createPostgresTranslator, type PostgresBindings } from 'lamassu/postgres';

const bindings = {
    document: {
        table: 'documents',
        columns: {
            folderId: 'folder_id',
            // A timestamptz column, compared as the floor of its milliseconds
            createdAt: { column: 'created_at', as: 'timestamptz' },
        },
        facts: {
            share: {
                table: 'doc_shares',
                key: { id: 'document_id' },
                subject: 'user_id',
                fields: { expiresAt: { column: 'expires_at', as: 'timestamptz' } },
            },
        },
    },
} as const satisfies PostgresBindings<TypesOfPolicy<typeof policy>>;

const translator = createPostgresTranslator(policy, bindings);
```

## Bindings

`PostgresBindings<Types>` maps each resource a translated scope reads to a `PostgresResource`. Only those resources need one.

| `PostgresResource` | Type                                      | Description                                                                                              |
| ------------------ | ----------------------------------------- | -------------------------------------------------------------------------------------------------------- |
| `table`            | `string`                                  | The table, or a view.                                                                                    |
| `schema`           | `string`                                  | Its schema, when it isn't on the search path.                                                            |
| `columns`          | `{ [column]?: string \| PostgresColumn }` | The database column of each of the policy's columns. A column not listed is the column of the same name. |
| `facts`            | `{ [fact]?: PostgresRelation }`           | The relation each relational row fact is read from.                                                      |

| `PostgresRelation` | Type                                     | Description                                                                                     |
| ------------------ | ---------------------------------------- | ----------------------------------------------------------------------------------------------- |
| `table`, `schema`  | `string`                                 | The relation's table (or view), as above.                                                       |
| `key`              | `{ [keyColumn]: string }`                | For each of the fact's key columns, the relation's column holding it.                           |
| `subject`          | `string`                                 | The column holding the subject: required for a `keyAndSubject` fact, and only for one.          |
| `element`          | `string`                                 | The column holding a set's elements: required for a set fact, and only for one.                 |
| `fields`           | `{ [field]?: string \| PostgresColumn }` | For a record fact, the column of each field. A field not listed is the column of the same name. |

`PostgresColumn` is `{ column, as: 'timestamptz' }`, for a `timestamp` column or record field stored as a Postgres time (`timestamptz`, or `timestamp`) rather than as epoch milliseconds. A key column can't be bound so, since keys are matched with `=`. Every name is quoted, so it is read as written.

## `PostgresQuery`

Every method returns `{ text, values, strings }`:

| Field     | Description                                                                                                                                                                                                                                                  |
| --------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `text`    | The SQL, with `$n` placeholders numbered in the order they appear.                                                                                                                                                                                           |
| `values`  | The placeholders' values, in order. A value carries no cast: Postgres infers each from the column it is compared with. A set is one array parameter, so the text doesn't change with the set's size.                                                         |
| `strings` | The SQL around the placeholders, one more than `values`, as a tagged template splits it: for a query builder that numbers its own parameters (Drizzle's `sql`, Kysely's). `text` can't be split on `$n` safely, since `$` is legal in a Postgres identifier. |

## `translator.where(scope, options?)`

The scope as a boolean expression over the resource's table, for the `WHERE` clause of a query of your own.

| Option           | Type            | Default | Description                                                                                                                                                                                                                                                                 |
| ---------------- | --------------- | ------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `alias`          | `string`        | `'t'`   | The table's alias in your query, a lowercase identifier.                                                                                                                                                                                                                    |
| `firstParameter` | `number`        | `1`     | The first placeholder's number, so the fragment can follow parameters of your own.                                                                                                                                                                                          |
| `shape`          | `'in' \| 'any'` | `'in'`  | How a test against a subquery that doesn't read the outer row is written: `x IN (SELECT ...)`, which Postgres can plan as a semi-join, or `x = ANY(ARRAY(SELECT ...))`, which runs the subquery once into an array. Both select the same rows; check the plan on your data. |

## `translator.page(scope, { limit, after?, order? })`

A page of candidate rows: every column under its policy name, in `order` and then by the key columns it doesn't hold, ascending (by key alone without an order), at most `limit` of them, after the position `after` (`null` or left out for the first page). Hand it a fetcher's `{ after, limit, order }` as they come. It writes one `SELECT` per branch of the scope, each ordered and limited, merged by `UNION` under the same `ORDER BY` and `LIMIT`, so each branch can use its own index. It always uses the `in` shape.

`order` is checked as the gate's `page` checks it, against the scope's views. `after` must hold a value of its column's type for each position column (a `LamassuUsageError` otherwise, since a cursor may come from a client); other fields are ignored, so a row serves. Values go in as rules read them: a `bigint` as a number, a `Date` as its epoch milliseconds.

- The `ORDER BY` names `ASC` or `DESC` for each column, and `NULLS FIRST` or `NULLS LAST` for a nullable one, as its `nulls` says, never Postgres's default, which differs by direction.
- When every column goes one way and none is nullable, a row is after the position by a row comparison, `(c1, ..., cn) > ($1, ..., $n)` (`<` descending). Otherwise it is written column by column.
- A column bound as `timestamptz` is ordered, and compared with a position, as `date_trunc('milliseconds', c, 'UTC')`, the millisecond a position holds. Rows within one millisecond would otherwise come in another order than their positions, and a page would skip or repeat them.
- An index on the order's columns and then the key serves a page: for a `timestamptz` column, an index on the expression, such as `CREATE INDEX ON documents (date_trunc('milliseconds', created_at, 'UTC') DESC, id)` for newest first. The time zone argument is what makes that expression indexable.

## `translator.count(scope)`

`SELECT count(*)` over the scope's rows, as the column `count`, a `bigint`. `pg` returns a `bigint` as a string unless you set a type parser (`types.setTypeParser(20, BigInt)`, or `Number` where counts stay small); [`countExact`](/packages/lamassu/reference/gate#gate-countexact-resource-views-count) needs a number.

## The SQL of each node

A row is selected when the `or` of the scope's branches and its filter are true for it; no branches is `FALSE`. Each node's SQL has the node's three-valued meaning, which is SQL's, so `NULL`s need no special case.

| Scope node               | SQL                                                                                                                                                                                                                                                                                                                              |
| ------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `const`                  | `TRUE`, `FALSE`                                                                                                                                                                                                                                                                                                                  |
| `and`, `or`, `not`       | `AND`, `OR`, `NOT`                                                                                                                                                                                                                                                                                                               |
| `eq` ... `ge`            | `=`, `<>`, `<`, `<=`, `>`, `>=`                                                                                                                                                                                                                                                                                                  |
| `in(x, set)`             | `x = ANY(set)`                                                                                                                                                                                                                                                                                                                   |
| `intersects(a, b)`       | `a && b` (array overlap)                                                                                                                                                                                                                                                                                                         |
| `isNull(t)`              | `t IS NULL`                                                                                                                                                                                                                                                                                                                      |
| `column`                 | the bound column of the row being tested                                                                                                                                                                                                                                                                                         |
| `field`, `element`       | the bound field or element column of the relation row, inside `related`                                                                                                                                                                                                                                                          |
| `value`                  | a parameter                                                                                                                                                                                                                                                                                                                      |
| `related(F, where)`      | `EXISTS` a row of `F`'s relation whose key columns equal the row's fact key columns (and, for `keyAndSubject`, whose subject column is the scope's subject) and for which `where` is true; with one key column and a `where` that reads no column of the row, `key IN (SELECT ...)` or `key = ANY(ARRAY(SELECT ...))` by `shape` |
| `unrelated(F, where)`    | `NOT EXISTS` of the same                                                                                                                                                                                                                                                                                                         |
| `visible(V, via, where)` | the row's `via` columns (a row value when there are several) `IN` the key columns of the rows of `V`'s resource for which `where` is true                                                                                                                                                                                        |

## Time columns

A column or field bound as `timestamptz` is compared as the floor of its epoch milliseconds, as the gate reads it. The translator rewrites the other side of each comparison, never the column, so an index on the column still serves it. With the column `t` on the left (a comparison with it on the right is flipped first) and a time `m` in milliseconds:

| Comparison | SQL                              |
| ---------- | -------------------------------- |
| `gt(t, m)` | `t >= at(m + 1)`                 |
| `ge(t, m)` | `t >= at(m)`                     |
| `lt(t, m)` | `t < at(m)`                      |
| `le(t, m)` | `t < at(m + 1)`                  |
| `eq(t, m)` | `(t >= at(m) AND t < at(m + 1))` |
| `ne(t, m)` | `(t < at(m) OR t >= at(m + 1))`  |

`at(m)` is `to_timestamp(m / 1000.0)` for a value, whose `m + 1` is computed before it is sent, or for a column of milliseconds, and `date_trunc('milliseconds', m, 'UTC')` (plus `INTERVAL '1 millisecond'` for `m + 1`) for another time column. So `expires_at > $1` is written `expires_at >= to_timestamp($1 / 1000.0)`, with `$1` one millisecond on. Where a time column is matched with another table's key column (a fact's key, a `visible` via), it is matched as `floor(extract(epoch FROM t) * 1000)`.

## What the database must agree on

An exact scope selects exactly the rows the gate allows only when the database agrees with the gate on two things the translator can't check.

- Strings compare by UTF-16 code unit, as the gate compares them. Keep compared columns `text` or `varchar` with a deterministic collation. A `char(n)` column ignores trailing spaces, `citext` ignores case, and a nondeterministic collation can match a row the gate doesn't. The same goes for a type that compares strings the gate holds apart as equal: a `uuid` matches `'A0EE…'` and `'a0ee…'` alike, a `numeric` matches `'1.0'` and `'1'`, and an enum orders by declaration under `<`. Hand the gate such values as the database writes them back (a `uuid` in lower case), or compare them only with `eq` on values that came from the database.
- A relation behind a record or boolean fact holds at most one row for each key (and subject). Give it a unique constraint, or for a view, make each pair occur once (`SELECT DISTINCT`). With two, the loader and the query can each read a different one. [`checkRelation`](/packages/lamassu/guides/testing) flags such duplicates in the rows a test seeds.

Your relational loaders must also answer what their relation holds, with no filter of their own (a share loader returns expired shares too, and the rule compares the expiry with `now`). Even over an exact scope, hand what a query returns to the gate: it checks the widened rules and picks the views.
