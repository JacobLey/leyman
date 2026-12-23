---
description: Gate rows on their way into your app with filter, require, read, fromKeys and fromCopies, mark what your data module returns as unchecked, and pick the call by where the rows came from.
---

# Gating reads

A read is checked after the query: the database returns rows, and the gate decides each one before the app uses it. Which call to make depends on what the caller expects (a list that may be short, or every row it asked for) and on where the rows came from (the resource's own table, a join, a cache).

Each call asks for views the same way, `{ views, optional }`. A row is returned only when every view in `views` is allowed, with the key and those views' columns as fields. Each view in `optional` is reported as `{ granted: true, value }` or `{ granted: false }` under `views`, never as a silent null.

The examples on this page use this policy and gate:

```ts
import { buildPolicy, createGate, defineSchema } from 'lamassu';

declare const db: {
    documentsByIds: (ids: readonly string[]) => Promise<({ id: string; workspaceId: string; title: string; body: string; createdBy: string } | null)[]>;
};
// ---cut---
const schema = defineSchema({
    subject: 'string',
    facts: { memberWorkspaces: 'set<string>' },
    resources: {
        document: {
            key: 'id',
            columns: { id: 'string', workspaceId: 'string', title: 'string', body: 'string', createdBy: 'string' },
            immutable: ['workspaceId', 'createdBy'],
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
            },
            body: { allow: [$.rule('author', $.eq($.col('createdBy'), $.subject()))] },
        },
    }),
});

const gate = createGate(policy, {
    principal: { kind: 'user', id: 'ada' },
    now: Date.now(),
    audit: () => {},
    sources: {
        facts: { memberWorkspaces: () => ['w1'] },
        // Rows by key, for read, fromKeys and delegations: one row or null per key, in order
        resources: { document: { load: async keys => db.documentsByIds(keys.map(key => key.id)) } },
    },
});
```

## `filter`, for lists

`filter` returns the rows the principal may see, in order, and how many it dropped. Use it for lists and search, where a short page is expected:

```ts
import type { Gate, TypesOfPolicy } from 'lamassu';
import { buildPolicy, defineSchema } from 'lamassu';

const policy = buildPolicy(
    defineSchema({
        subject: 'string',
        resources: {
            document: {
                key: 'id',
                columns: { id: 'string', workspaceId: 'string', title: 'string', body: 'string', createdBy: 'string' },
                views: { envelope: ['id', 'title'], body: ['id', 'body'] },
            },
        },
    }),
    { document: $ => ({ views: { envelope: { allow: [] }, body: { allow: [] } } }) }
);
declare const gate: Gate<TypesOfPolicy<typeof policy>>;
declare const rows: { id: string; workspaceId: string; title: string; body: string; createdBy: string }[];
// ---cut---
const { visible, deniedCount } = await gate.filter('document', rows, {
    views: ['envelope'],
    optional: ['body'],
});
for (const document of visible) {
    console.log(document.title);
    if (document.views.body.granted) {
        console.log(document.views.body.value.body);
    }
}
```

A returned row holds only the key and the columns of the views asked for, so a column the caller wasn't allowed can't be read by mistake. The rows you hand in must have every column the views' rules read, not only the views' own: the gate throws `LamassuRowError` for a missing column, or one of the wrong type, rather than deciding on a guess.

## `require`, when every row is expected

`require` returns every row, or throws `LamassuDeniedError` carrying the verdict of each denied row and view. Use it where a denied row means a bug rather than a normal answer: a document's attachments loaded by its id, ids handed over by another service. A list that quietly drops a row hides the bug that dropped it.

## `read`, one row by key

`read` loads one row by key through the resource's `load` and gates it. A row that doesn't exist and a row the principal may not see both come back `{ found: false }`, so an endpoint returns the same 404 either way and never says that a hidden row exists.

```ts
import type { Gate, TypesOfPolicy } from 'lamassu';
import { buildPolicy, defineSchema } from 'lamassu';

const policy = buildPolicy(
    defineSchema({
        subject: 'string',
        resources: {
            document: {
                key: 'id',
                columns: { id: 'string', title: 'string', body: 'string' },
                views: { envelope: ['id', 'title'], body: ['id', 'body'] },
            },
        },
    }),
    { document: $ => ({ views: { envelope: { allow: [] }, body: { allow: [] } } }) }
);
declare const gate: Gate<TypesOfPolicy<typeof policy>>;
// ---cut---
const found = await gate.read('document', { id: 'd1' }, { views: ['envelope', 'body'] });
if (!found.found) {
    // 404, whether d1 is missing or hidden
} else {
    console.log(found.value.title, found.value.body);
}
```

`read` loads one key at a time: concurrent `read`s of different keys are separate loads. For many keys, use `fromKeys`, which loads them in one batch.

## `fromKeys`, for rows from a join or a raw query

A query the gate has no say over (a join, a raw SQL query, an ORM's nested result) can return one row's key next to another row's columns: a join on the wrong column hands back document A's id with document B's body, and a gate that checked the row would approve A and return B's body. `fromKeys` reads only the key of each object it is given, loads the rows by key through `load`, and gates those:

```ts
import type { Gate, TypesOfPolicy } from 'lamassu';
import { buildPolicy, defineSchema, unchecked } from 'lamassu';

const policy = buildPolicy(
    defineSchema({
        subject: 'string',
        resources: {
            document: {
                key: 'id',
                columns: { id: 'string', title: 'string' },
                views: { envelope: ['id', 'title'] },
            },
        },
    }),
    { document: $ => ({ views: { envelope: { allow: [] } } }) }
);
declare const gate: Gate<TypesOfPolicy<typeof policy>>;
declare const query: (text: string, values: readonly unknown[]) => Promise<{ id: string }[]>;
declare const userId: string;
// ---cut---
// Documents shared with the user, newest share first: only the ids leave the join
const keys = await query(
    'SELECT d.id FROM documents d JOIN doc_shares s ON s.document_id = d.id WHERE s.user_id = $1 ORDER BY s.created_at DESC LIMIT 20',
    [userId]
);
const { visible, deniedCount } = await gate.fromKeys('document', unchecked(keys), {
    views: ['envelope'],
    mode: 'filter',
});
```

`mode` is required, since whether a denied row is dropped or fails the request is a choice no default should make. `'filter'` returns what `filter` returns, a key with no row counting as denied. `'require'` returns every row or throws `LamassuDeniedError`, where a key with no row has a verdict decided by `not-found`. The rows come back in the order of the keys, and a key given twice gives its row twice.

## `fromCopies`, for copies that may be stale

`fromCopies` checks rows from a copy (a search index, a cache) without loading them. Only the rules that give the same answer on a stale copy run: rules that read immutable columns, viewer facts, and row facts keyed by immutable columns, which the gate loads fresh. It returns `allowed` rows, `denied` keys, and `recheck` keys for the rows the copy can't decide, which you read by key with `fromKeys`. See [Search copies](/packages/lamassu/guides/search) for the pattern.

## Which call takes rows from where

| Rows                                                                      | Call                   | Why                                                                          |
| ------------------------------------------------------------------------- | ---------------------- | ---------------------------------------------------------------------------- |
| selected from the resource's own table, every column as stored            | `filter` or `require`  | the gate decides on the columns it is handed                                 |
| from a join, a raw query or an ORM's, where a column may be another row's | `fromKeys`             | only the key is read; the row is loaded through `load`                       |
| a page or count whose query is a join                                     | a fetcher's `{ keys }` | the same, inside `page` and `countVisible`                                   |
| a copy that may be stale: a cache, a search index                         | `fromCopies`           | decides only what a stale copy can't get wrong; the rest come back `recheck` |
| one row by key                                                            | `read`                 | loads and gates it, and tells no one a missing row from a denied one         |

## Marking rows as unchecked

A row from the datastore isn't safe to use until the gate has checked it. `unchecked(rows)` marks what your data module returns: it changes only the type, and an `Unchecked<Row>` has no fields to read. Every call of the gate takes unchecked rows as it takes plain ones, so the gate is the only way to turn them into values.

That holds only while nothing else can query the database. Keep the client in one data module and forbid importing it anywhere else with a lint rule, here with `pg` and the data module in `src/data/`:

```js
export default [
    {
        files: ['src/**/*.ts'],
        ignores: ['src/data/**'],
        rules: {
            'no-restricted-imports': [
                'error',
                { paths: [{ name: 'pg', message: 'Query through src/data, which returns rows only the gate reads.' }] },
            ],
        },
    },
];
```

## Values from a database

The gate takes rows as drivers and ORMs return them. An `integer` or `timestamp` may be a `bigint` within the safe range, and a `timestamp` may be a `Date`, which is read as the floor of its milliseconds. A `bigint` outside the safe range or an invalid `Date` fails the call rather than losing precision, as a `LamassuRowError` in a row and a `LamassuLoaderError` from a loader.

Rows come back in the encoding they were handed in, so a row of `bigint` ids returns `bigint` ids, and the types say so. A page's rows have its fetcher's row type (`CandidateFetcher<Types, 'document', DocumentRow>`). Keys and positions are the exception. The keys a loader gets, a fetcher's `after` and an unsealed `nextCursor` hold numbers, so a cursor is plain JSON.

A few encodings still need mapping first:

| Source  | Returns                                                                 | For the gate                                                                                                                                    |
| ------- | ----------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------- |
| `pg`    | `int8` (`bigint`) and `numeric` as strings, `int8[]` as strings         | parse `int8` with `types.setTypeParser(20, BigInt)`, and `int8[]` (1016) with an array parser, such as `postgres-array`'s `parse(text, BigInt)` |
| `pg`    | `Infinity` for a `timestamptz` of `'infinity'`                          | no timestamp, so it is refused: store null for no end, in a `timestamp?` column                                                                 |
| `pg`    | `date` as a `Date` at local midnight                                    | a `date` is no timestamp: read it as text, or declare a `bigint` column                                                                         |
| Prisma  | `Decimal` for `Decimal` columns                                         | map to a number, or keep it out of the policy's columns                                                                                         |
| Drizzle | `bigint({ mode: 'number' \| 'bigint' })`, `timestamp({ mode: 'date' })` | as they are; `mode: 'string'` needs parsing                                                                                                     |

A string must be well-formed Unicode, as database text always is: a lone surrogate is refused like a value of the wrong type.

## Snapshots

A call reads each column it needs from a row once, when it checks the row, and from then on decides on and returns only what it read. An ORM entity refreshed in place while the gate awaits a loader changes nothing the gate decides or returns.

## Bypassing the gate

`gate.unsafeBypass(resource, rows, { reason })` returns rows unchecked, after reporting the bypass, with the rows' keys and the reason, to the audit sink. It is for migrations and support tools. The rows it returns are as handed in, and anything loaded from them later goes through the gate again.
