---
description: List rows a page at a time with gate.page, over candidates from a fetcher of yours, with sealed cursors, ordered pages, and counts with countVisible and countExact.
---

# Pages and counts

`gate.page` lists the rows a principal may see, a page at a time. You give it a **fetcher**, a function that returns candidate rows, and it decides each candidate as `filter` does, fetching again until the page is full. The fetcher can run the [Postgres translator's](/packages/lamassu/guides/scopes) query for the request's scope, a query of your own, or ignore the scope. A fetcher that returns too much makes a page slow, never leaky, since the gate decides every row.

## A page

```ts
import type { CursorSeal, Gate, TypesOfPolicy } from 'lamassu';
import type { PostgresTranslator } from 'lamassu/postgres';
import { buildPolicy, defineSchema, unchecked } from 'lamassu';

const policy = buildPolicy(
    defineSchema({
        subject: 'string',
        resources: {
            document: {
                key: 'id',
                columns: { id: 'string', workspaceId: 'string', title: 'string', createdAt: 'timestamp' },
                views: { envelope: ['id', 'title', 'createdAt'] },
            },
        },
    }),
    { document: $ => ({ views: { envelope: { allow: [] } } }) }
);
interface Document {
    id: string;
    workspaceId: string;
    title: string;
    createdAt: Date;
}
declare const gate: Gate<TypesOfPolicy<typeof policy>>;
declare const translator: PostgresTranslator;
declare const query: (text: string, values: readonly unknown[]) => Promise<Document[]>;
declare const cursor: CursorSeal;
declare const request: { readonly cursor?: string };
// ---cut---
const { visible, nextCursor } = await gate.page('document', {
    views: ['envelope'],
    limit: 50,
    maxFetches: 3,
    // Seals nextCursor, and opens the `after` the client sends back
    cursor,
    after: request.cursor ?? null,
    fetch: async ({ scope, after, limit, order }) => {
        const page = translator.page(scope, { after, limit, order });
        return unchecked(await query(page.text, page.values));
    },
});
```

The fetcher gets `{ after, limit, scope, order }` and returns at most `limit` rows that come after the position `after` (from the start when it is `null`). A page fetches `batchSize` candidates at a time (`limit` by default) until it has `limit` visible rows, the candidates run out (a batch shorter than asked for), or it has fetched `maxFetches` times. It returns the visible rows and `nextCursor`, the position of the last candidate it looked at, or `null` at the end.

There is no time budget: `maxFetches` is how much a page may cost, and it is required. So a page can come back short, or empty, with a `nextCursor` to go on from, when the candidates it fetched were mostly hidden. An exact scope's query returns only rows the gate allows, so its pages are full after one fetch. A widened scope, or a fetcher that ignores the scope, may need several.

The gate doesn't check the fetcher's order, since a row updated between two fetches could make a correct fetcher look wrong. It does check that the walk advances: a fetcher that returns a key again at a position it had before in the same walk (the key it was asked to come after included) fails the call with `LamassuLoaderError` rather than count a row twice. In an ordered page, a row updated between two fetches can come again at a new position, after the cursor; it was already decided where it first came, so it is skipped: not loaded, decided, counted or returned again. It still counts toward its batch's length, and the walk goes on from its new position, which may be `nextCursor`. Without an order a position is the key, so any key returned again fails. A fetcher that returns more than `limit` rows fails the same way.

## Cursors

`nextCursor` names the last candidate looked at, which may be a row the principal can't see, and comes back from the client as the next `after`. So every walk says how its cursors cross, with the required `cursor` option:

- `{ seal, open }`, two functions of yours that seal a position into a string with your own secret (an authenticated cipher such as AES-GCM) and open it again. `nextCursor` and `after` are then strings. A cursor `open` throws on, or one that opens to something other than a position of the resource with values of its types, fails the call with `LamassuUsageError` before anything is fetched.
- `'unsafePlain'`, for plain positions, only where the caller is your own code (a job walking every row). The position is then an object, and `after` is checked as a key is.

```ts
import type { CursorSeal } from 'lamassu';

// AES-GCM under a secret only the server holds, from your crypto library
declare const encrypt: (plain: string) => Promise<string>;
declare const decrypt: (sealed: string) => Promise<string>;
// ---cut---
const cursor: CursorSeal = {
    seal: async position => encrypt(JSON.stringify(position)),
    // Throws on a cursor it didn't seal, which the gate reports as a usage error
    open: async sealed => JSON.parse(await decrypt(sealed)) as unknown,
};
```

The gate holds no secret of its own. Use one secret for every server that may get a cursor back, since a cursor sealed by one request is opened by the next. The [documents demo](https://github.com/JacobLey/leyman/blob/main/demos/lamassu-documents/src/lib/cursor.ts) seals with AES-256-GCM from `node:crypto`.

A cursor belongs to the listing that made it: the same resource, order and fetcher. The gate checks a cursor's columns and types, not where it came from, so a cursor from a newest-first page handed to an oldest-first page of the same columns is accepted and continues from the wrong place. Every row is still gated, so nothing leaks, but the page is wrong. Where clients choose the order, bind the seal to the listing, such as by sealing with the order as the cipher's associated data, so a cursor from another listing fails to open:

```ts
import type { CursorSeal } from 'lamassu';

// AES-GCM under a secret only the server holds: opening fails when the associated data differs
declare const encrypt: (plain: string, associated: string) => Promise<string>;
declare const decrypt: (sealed: string, associated: string) => Promise<string>;
// ---cut---
const cursorFor = (listing: string): CursorSeal => ({
    seal: async position => encrypt(JSON.stringify(position), listing),
    open: async sealed => JSON.parse(await decrypt(sealed, listing)) as unknown,
});

const newestFirst = cursorFor('documents by createdAt desc');
```

## Ordered pages

Most lists have an order of their own, newest first or by title. Pass `order`, and the fetcher is asked for rows in that order, then by key ascending, so no two rows tie:

```ts
import type { CursorSeal, Gate, TypesOfPolicy } from 'lamassu';
import type { PostgresTranslator } from 'lamassu/postgres';
import { buildPolicy, defineSchema, unchecked } from 'lamassu';

const policy = buildPolicy(
    defineSchema({
        subject: 'string',
        resources: {
            document: {
                key: 'id',
                columns: { id: 'string', title: 'string', createdAt: 'timestamp', dueAt: 'timestamp?' },
                views: { envelope: ['id', 'title', 'createdAt', 'dueAt'] },
            },
        },
    }),
    { document: $ => ({ views: { envelope: { allow: [] } } }) }
);
declare const gate: Gate<TypesOfPolicy<typeof policy>>;
declare const translator: PostgresTranslator;
declare const query: (text: string, values: readonly unknown[]) => Promise<{ id: string; title: string; createdAt: Date; dueAt: Date | null }[]>;
declare const cursor: CursorSeal;
// ---cut---
const newestFirst = await gate.page('document', {
    views: ['envelope'],
    order: [{ column: 'createdAt', direction: 'desc' }],
    limit: 50,
    maxFetches: 3,
    cursor,
    fetch: async ({ scope, after, limit, order }) => {
        const page = translator.page(scope, { after, limit, order });
        return unchecked(await query(page.text, page.values));
    },
});

// A nullable column says where its nulls go
const dueSoonest = await gate.page('document', {
    views: ['envelope'],
    order: [{ column: 'dueAt', direction: 'asc', nulls: 'last' }],
    limit: 50,
    maxFetches: 3,
    cursor,
    fetch: async ({ scope, after, limit, order }) => {
        const page = translator.page(scope, { after, limit, order });
        return unchecked(await query(page.text, page.values));
    },
});
```

- An order column must be a key column or a column of a view the page requires, and not a set. Ordering by a column the caller can't read would show its values through the order of the rows it can, so anything else fails with `LamassuUsageError`, and the types allow only those.
- `nulls` is required for a nullable column and refused for one that is never null, because Postgres's default differs by direction.
- A position is then the key and the order's columns. The next page starts right after the last row looked at, even when that row has since been deleted or moved, with no lookup of it.
- A plain cursor of an ordered page shows the last candidate's order values, from a row the caller may not see, to whoever holds it. That is one more reason to seal cursors that leave your code.

The translator's `page` query orders and starts after a position as the gate expects, so it can be handed `after`, `limit` and `order` as they come. An index on the order's columns and then the key serves it; for a `timestamptz` column, see [Time columns](/packages/lamassu/guides/scopes#time-columns).

## Fetchers that return keys

A fetcher whose query the gate has no say over, such as a join, returns `{ keys }` instead of rows: the position of each candidate (its key, and in an ordered page its order columns). The gate loads those rows by key through the resource's `load`, as [`fromKeys`](/packages/lamassu/guides/reads#fromkeys-for-rows-from-a-join-or-a-raw-query) does, and takes each candidate's position from what the fetcher returned rather than from the row it loads, so the walk goes on from a key whose row is gone:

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
declare const folderId: string;
// ---cut---
const page = await gate.page('document', {
    views: ['envelope'],
    limit: 20,
    maxFetches: 2,
    cursor: 'unsafePlain',
    fetch: async ({ after, limit }) => ({
        keys: unchecked(
            await query(
                'SELECT d.id FROM documents d JOIN folder_closure c ON c.descendant_id = d.folder_id WHERE c.ancestor_id = $1 AND d.id > $2 ORDER BY d.id LIMIT $3',
                [folderId, after?.id ?? '', limit]
            )
        ),
    }),
});
```

## Counting

`gate.countVisible(resource, { views, fetch, cursor, batchSize, maxFetches })` walks the candidates as `page` does, without a limit, and returns `{ count, nextCursor }`. Every row it counts passes the gate. A `nextCursor` that isn't `null` means it ran out of fetches first: pass it as `after` to go on counting. A count has no order, and its fetcher is asked with `order: []`.

`gate.countExact(resource, { views, count })` hands the scope to your `count` function, such as one running the translator's `count` query, and returns its answer without gating a single row. That is only right when the scope is exact, so it throws `LamassuUsageError` unless `describePolicy` reports each view's scope exact for the principal's kind. Exactness is judged from the policy alone, never from the request's facts, so whether an endpoint can count never depends on who is asking.

```ts
import type { Gate, TypesOfPolicy } from 'lamassu';
import type { PostgresTranslator } from 'lamassu/postgres';
import { buildPolicy, defineSchema } from 'lamassu';

const policy = buildPolicy(
    defineSchema({
        subject: 'string',
        resources: {
            document: { key: 'id', columns: { id: 'string', title: 'string' }, views: { envelope: ['id', 'title'] } },
        },
    }),
    { document: $ => ({ views: { envelope: { allow: [] } } }) }
);
declare const gate: Gate<TypesOfPolicy<typeof policy>>;
declare const translator: PostgresTranslator;
declare const query: (text: string, values: readonly unknown[]) => Promise<{ count: string }[]>;
// ---cut---
const total = await gate.countExact('document', {
    views: ['envelope'],
    count: async scope => {
        const sql = translator.count(scope);
        const [row] = await query(sql.text, sql.values);
        // count(*) is a bigint, which pg returns as a string
        return Number(row!.count);
    },
});
```

Both count only rows the gate allows. A count of every row says more than a list does: "41 documents" next to a list of 40 the user can open tells them a hidden document exists. So count over the same views the list shows. [Aggregates beyond a count](/packages/lamassu/guides/aggregates) covers sums, averages and totals the gate can't check row by row.
