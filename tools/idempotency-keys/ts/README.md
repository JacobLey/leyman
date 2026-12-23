<div style="text-align:center">

# idempotency-keys

Server-side support for the Idempotency-Key header, so clients can safely retry a POST. Works across instances on a shared store, with Postgres, DynamoDB and Valkey built in.

[![npm package](https://badge.fury.io/js/idempotency-keys.svg)](https://www.npmjs.com/package/idempotency-keys)
[![License](https://img.shields.io/npm/l/idempotency-keys.svg)](https://github.com/JacobLey/leyman/blob/main/tools/idempotency-keys/ts/LICENSE)

</div>

When a client sends a `POST` and the connection drops before the response arrives, it has no way to know whether the server got the request. Retrying might create a second order, or send a second email. The fix that Stripe popularized, and that is now an [IETF draft](https://datatracker.ietf.org/doc/html/draft-ietf-httpapi-idempotency-key-header-09), is the `Idempotency-Key` header: the client generates a unique key and sends it with every attempt of the same request, and the server remembers what it answered for that key.

`idempotency-keys` is a library to handle these requests on the server, storing the keys in a store every instance shares: Postgres, DynamoDB or Valkey, or one you write. Wrap a handler with `handle()`, and the first request with a given key runs normally and has its response saved. Retries with the same key get the saved response back instead of running the handler again. Since the keys aren't kept in memory, it works no matter which instance a retry lands on.

It also covers the cases that are easy to get wrong:

- A retry that arrives while the first request is still running waits for it to finish, rather than running alongside it.
- A key reused on a different request (a different body, say) gets a `422`, not the other request's response.
- If a server crashes mid-request, its hold on the key expires after a timeout and the next retry runs. With Postgres, the key and your own writes can be [one transaction](#if-the-server-dies-mid-request), so the retry never repeats a write that was made.
- A Go server can share the same keys, since both implementations follow one [specification](https://github.com/JacobLey/leyman/blob/main/tools/idempotency-keys/SPEC.md). This package implements version 1.2 of it, exported as `SPEC_VERSION`.

Use the Postgres or DynamoDB store when a duplicate would really hurt, like a payment. Valkey works too, but a failover or a flush can lose keys, and a retry after that runs again. Any other database can hold the keys through a store of your own, written to a short [contract](#writing-a-store).

Guides and the full reference are on the [docs site](https://jacobley.github.io/leyman/packages/idempotency-keys/).

## Contents

- [Install](#install)
- [Example](#example)
- [Usage](#usage)
  - [Hono](#hono)
  - [Without fetch](#without-fetch)
  - [If the server dies mid-request](#if-the-server-dies-mid-request)
  - [Which responses are stored](#which-responses-are-stored)
  - [Writing a store](#writing-a-store)
- [API](#api)
  - [IdempotencyKeys](#idempotencykeys)
  - [PostgresStore](#postgresstore)
  - [DynamoDbStore](#dynamodbstore)
  - [ValkeyStore](#valkeystore)
  - [PostgresNotifier](#postgresnotifier)
  - [ValkeyNotifier](#valkeynotifier)
  - [Hashes and keys](#hashes-and-keys)
  - [Errors](#errors)
- [Limits](#limits)

## Install

```sh
npm i idempotency-keys
```

ESM only, for Node.js 22.12 or later. It has no dependencies: bring your own Postgres, DynamoDB or Valkey client. The protocol, `handle()` and the store interfaces come from `idempotency-keys`; the built-in adapters from `idempotency-keys/postgres` (`PostgresStore`, `PostgresNotifier`, `createTableSql`), `idempotency-keys/dynamodb` (`DynamoDbStore`, `createTableInput`, `updateTimeToLiveInput`) and `idempotency-keys/valkey` (`ValkeyStore`, `ValkeyNotifier`). The core needs only `fetch`'s `Request` and `Response` and WebCrypto; the Valkey adapters also import `node:buffer`, which Bun, Deno and Workers (`nodejs_compat`) provide.

## Example

<!-- twoslash
/// <reference types="node" />
declare function userId(request: Request): Promise<string>;
declare function createNote(request: Request): Promise<Response>;
-->

```ts
import pg from 'pg';
import { IdempotencyKeys } from 'idempotency-keys';
import { createTableSql, PostgresNotifier, PostgresStore } from 'idempotency-keys/postgres';

const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL });
// Once, in a migration
await pool.query(createTableSql());

const listener = new pg.Client({ connectionString: process.env.DATABASE_URL });
await listener.connect();

const keys = new IdempotencyKeys({
    store: new PostgresStore({ client: pool }),
    notifier: await PostgresNotifier.listen({ publisher: pool, listener }),
    // Such as a response that couldn't be stored: its caller still gets it, but a retry may run again
    onError: error => console.error(error),
});

// In any handler over fetch's Request and Response (Hono, Bun, Deno, Next.js route handlers...)
export const POST = async (request: Request): Promise<Response> =>
    keys.handle(request, { scope: await userId(request), operation: 'createNote' }, async req => createNote(req));
```

Requests without an `Idempotency-Key` header go straight to the handler. If you'd rather reject them, pass `required: true` and they get a `400`.

The notifier is optional. Without it, a retry waiting on a running request polls the store, 50 ms after its first try and then twice as long each time, up to a second apart (not configurable: it is only the fallback for a lost notification). With it, the retry is woken as soon as the first request finishes, even when that happened on another instance.

## Usage

Keys are kept per caller. Pass the user or tenant id as `scope`, so that two users who happen to send the same key don't collide.

`operation` is optional. If you set it (an OpenAPI `operationId` works well), a client can reuse the same key on different endpoints and each is treated separately. If you leave it out, a key belongs to the caller as a whole, and reusing it on another endpoint gets a `422`.

When `handle()` turns a request away itself, it responds with an [RFC 9457](https://www.rfc-editor.org/rfc/rfc9457) problem document (`application/problem+json`), using the status codes from the IETF draft:

| Status | When                                                                                                |
| ------ | --------------------------------------------------------------------------------------------------- |
| `400`  | The `Idempotency-Key` header can't be read, or the operation requires one and the request has none. |
| `409`  | A request with the key is still running, and waiting `waitMs` for it ran out.                       |
| `422`  | The key was used on a different request (another method, path, query, body or named header).        |

To send something else, pass your own `problem` function.

Keys expire after 24 hours by default (`ttlMs`). Postgres doesn't delete expired rows by itself. They do no harm, since the next request with the same key overwrites the row, but the table keeps growing, so call `deleteExpired()` from a scheduled job.

### Hono

As middleware, after authentication and a body-size limit (`handle()` reads the whole body to fingerprint it), before the route's handler:

<!-- twoslash
import type { MiddlewareHandler } from 'hono';
import type { IdempotencyKeys } from 'idempotency-keys';
declare const keys: IdempotencyKeys;
declare const requireUser: MiddlewareHandler<{ Variables: { userId: string } }>;
declare function createNote(body: unknown): Promise<{ id: string; text: string }>;
-->

```ts
import { Hono } from 'hono';
import { bodyLimit } from 'hono/body-limit';

const app = new Hono<{ Variables: { userId: string } }>();

app.post(
    '/notes',
    requireUser,
    bodyLimit({ maxSize: 64 * 1024 }),
    async (c, next) => {
        // Assigned, not returned: once the handler has set `c.res`, Hono ignores a middleware's return value
        // (https://github.com/honojs/hono/blob/v4.13.14/src/compose.ts#L67) and would send the handler's response,
        // whose body `handle()` already read to store it
        c.res = await keys.handle(c.req.raw, { scope: c.get('userId'), operation: 'createNote' }, async request => {
            // The handler reads its request from the context: this one's signal
            // never aborts when the caller hangs up
            c.req.raw = request;
            await next();
            return c.res;
        });
    },
    async c => c.json(await createNote(await c.req.json()), 201)
);
```

Hono turns an error thrown by a handler after this middleware into a response inside `next()`, usually a `500`, so `handle()` never sees the error. It stores that `500` like any other, and a retry gets it back rather than running again. If your handlers are transactional, [release `5xx` responses](#which-responses-are-stored) and a retry runs.

### Without fetch

`begin()` is the same flow for any framework. Hash the request with `computeFingerprint()`, then run, replay, or answer as it says:

<!-- twoslash
import type { IdempotencyKeys, StoredResponse } from 'idempotency-keys';
declare const keys: IdempotencyKeys;
// The request's parts, as the framework gives them
declare const headerValues: readonly string[];
declare const method: string;
declare const pathAndQuery: string;
declare const headers: readonly (readonly [string, string])[];
declare const body: Uint8Array;
declare const scope: string;
declare function createNote(): Promise<StoredResponse>;
declare function report(error: unknown): void;
declare function conflict409(): StoredResponse;
declare function unprocessable422(): StoredResponse;
-->

```ts
import { computeFingerprint, parseIdempotencyKey } from 'idempotency-keys';

async function createNoteOnce() {
    // One value per Idempotency-Key header received: with node:http, req.headersDistinct['idempotency-key'] ?? []
    const key = parseIdempotencyKey(headerValues); // throws IdempotencyKeyHeaderError: a 400
    if (key === null) {
        return createNote(); // no key: runs as it would without the library
    }
    const fingerprint = await computeFingerprint({ method, target: pathAndQuery, headers, named: [], body });
    const result = await keys.begin({ scope, operation: 'createNote', key, fingerprint });

    switch (result.outcome) {
        case 'run': {
            // A response is { status, headers: [name, value][], body: Uint8Array }, not a fetch Response
            const response = await createNote();
            try {
                await result.attempt.respond(response); // stored, released by the policy, or lost
            } catch (error) {
                // The note was created, so the caller gets its response, which a retry couldn't give
                report(error);
            }
            return response;
        }
        case 'replay': {
            // The response as stored: a replay adds Idempotent-Replayed, as handle() does
            const { status, headers, body } = result.response;
            return { status, headers: [...headers, ['idempotent-replayed', 'true'] as const], body };
        }
        case 'conflict':
            return conflict409();
        case 'mismatch':
            return unprocessable422();
    }
}
```

An attempt that never ends (its server crashed, or the handler threw) holds the key until its lease runs out, then the next request with the key runs.

A request that may run longer than `leaseMs` (a job, say) renews its lease with `attempt.renew()` more often than `leaseMs`, from a heartbeat: each renewal moves the lease to run out `leaseMs` from then, and the key to expire `ttlMs` from then. It resolves to `false` once the attempt no longer holds the key (another request took over, the attempt ended, or the key expired), and the request should then stop, since another may be running it.

### If the server dies mid-request

The key is held by a lease (`leaseMs`), and once it runs out, the next request with the key runs. Most of the time that is right, because the first request never finished. But the handler's write and the stored response are two commits, and a server that dies between them leaves a write nobody recorded, so the retry writes again.

If a second write would hurt and it goes to Postgres, make them one commit. Open a transaction for the request, pass its client to both the handler and `new PostgresStore({ client })`, and commit once `handle()` returns: the claim, the write and the response are then stored together or not at all. The docs have the [whole example and its limits](https://jacobley.github.io/leyman/packages/idempotency-keys/guides/stores#one-transaction-with-your-writes), and it runs as a [test](https://github.com/JacobLey/leyman/blob/main/tools/idempotency-keys/ts/test/integration/transaction.spec.ts).

No store can do that for a call to another service. Pass the key on to a payment provider as its own `Idempotency-Key`, so a repeated call is recognized there.

### Which responses are stored

By default every response is stored except a `429` (Too Many Requests), which says nothing was done. That includes a `5xx`: a handler that failed halfway may have written something, and running it again could write it twice. If your handlers are transactional, release `5xx` responses too, so a retry runs again:

<!-- twoslash
import { IdempotencyKeys, type IdempotencyStore } from 'idempotency-keys';
declare const store: IdempotencyStore;
declare const report: (error: unknown) => void;
-->

```ts
const keys = new IdempotencyKeys({
    store,
    respondPolicy: ({ status }) => (status === 429 || status >= 500 ? 'release' : 'complete'),
    onError: report,
});
```

A response a replay couldn't send (a status that isn't a whole number from 200 to 599, or a body on a `204`, `205` or `304`) can't be stored at all: `respond()` rejects with `IdempotencyKeysResponseError` before asking the policy or touching the store, and the attempt still holds the key, to respond again or release. `handle()` never gets one from `fetch`'s `Response`, which can't be built that way.

### Writing a store

`store` takes anything implementing `IdempotencyStore`: `claim`, `complete`, `release` and, optionally, `renew` (without it, `attempt.renew()` rejects with `IdempotencyKeysRenewUnsupportedError`), as the [specification](https://github.com/JacobLey/leyman/blob/main/tools/idempotency-keys/SPEC.md#stores) defines them. The library does the hashing, waiting, policy and notifying, so a store only keeps records, and its [contract](https://github.com/JacobLey/leyman/blob/main/tools/idempotency-keys/SPEC.md#the-store-contract) is short:

- Each operation is atomic for its identity: of two concurrent claims on a free key, exactly one gets `claimed`.
- A claim that finds its own token in a running record is `claimed`: the store's client lost the first answer and sent it again. Every claim has a new random token, so any other token is another request's.
- Reads see every completed write, from any server.
- A record past its `ttlMs` counts as absent to every operation, whether or not it was deleted yet.
- Every time is measured on one clock: the store's own, or else the servers' (then `leaseMs` must also cover the drift between them).
- A failure rejects, never answers, so a request never runs unprotected.
- A store that can lose records says so.

The [test helpers](https://github.com/JacobLey/leyman/blob/main/tools/idempotency-keys/ts/test/helpers/memory-store.ts) hold a short in-memory store that keeps every point, and runs the same test vectors as the built-in stores; the [docs](https://jacobley.github.io/leyman/packages/idempotency-keys/guides/writing-a-store) walk through it. Only a store with the built-in layouts shares keys with a Go server.

## API

### `IdempotencyKeys`

#### `new IdempotencyKeys(options)`

| Option               | Type                                    | Default                | Description                                                                                                                                                                                                                                                                                                                |
| -------------------- | --------------------------------------- | ---------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `store`              | `IdempotencyStore`                      | —                      | Required. A `PostgresStore`, a `DynamoDbStore`, a `ValkeyStore`, or [your own](#writing-a-store).                                                                                                                                                                                                                          |
| `onError`            | `(error, identity) => void`             | —                      | Required. Called with a failure that doesn't fail the request: announcing an ended request failed (other servers notice by polling), or in `handle()` the response couldn't be stored or released, by the store or as one a replay couldn't send (the caller still gets it, and the key is held until its lease runs out). |
| `notifier`           | `IdempotencyNotifier`                   | none                   | Wakes waiting requests, on this server and others, when a key's request ends. Without one, they only poll.                                                                                                                                                                                                                 |
| `ttlMs`              | `number`                                | `86_400_000` (24 h)    | How long a key lasts from when it was last claimed or renewed.                                                                                                                                                                                                                                                             |
| `leaseMs`            | `number`                                | `60_000`               | How long a request may run, from its claim or last `attempt.renew()`, before another may take over. Longer than your slowest handler (or the longest time between renewals), so a slow request never runs twice. Below `ttlMs`.                                                                                            |
| `waitMs`             | `number`                                | `10_000`               | How long a duplicate waits on a running request before a `409`. `0` answers at once.                                                                                                                                                                                                                                       |
| `respondPolicy`      | `(response) => 'complete' \| 'release'` | `defaultRespondPolicy` | Which responses are stored (`complete`) and which free the key (`release`). The default releases only a `429`.                                                                                                                                                                                                             |
| `fingerprintHeaders` | `readonly string[]`                     | `[]`                   | Headers that must match on a reused key in `handle()`, in any case.                                                                                                                                                                                                                                                        |
| `problem`            | `(kind, request) => Response`           | `problemResponse`      | `handle()`'s answer to `'missing-key'`, `'invalid-key'`, `'conflict'` or `'mismatch'`.                                                                                                                                                                                                                                     |

Durations are whole milliseconds. **Throws** `IdempotencyKeysOptionError` for a duration below 1 (`waitMs` below 0) or not whole, a `leaseMs` not below `ttlMs`, or a `fingerprintHeaders` name that isn't well-formed Unicode.

#### `.handle(request, options, run)`

Reads the request's `Idempotency-Key`, runs `run(request)` for the first request with the key, and stores its response by the policy. Another request runs it again only if the first [never answered](#if-the-server-dies-mid-request) and its lease ran out, or the policy released its response. The fingerprint is the method, the path and query of `request.url`, the `fingerprintHeaders` and the body, read from a clone, so both the request and the copy `run` gets are unread.

| Parameter           | Type                                                               | Description                                                       |
| ------------------- | ------------------------------------------------------------------ | ----------------------------------------------------------------- |
| `request`           | `Request`                                                          | The request.                                                      |
| `options.scope`     | `string`                                                           | Required, not empty. Who is calling.                              |
| `options.operation` | `string`                                                           | Not empty. Which operation the request is for.                    |
| `options.required`  | `boolean`                                                          | Whether a request without a key is a `400`. `false` by default.   |
| `run`               | `(request: Request, running: RunningRequest) => Promise<Response>` | Runs the request it is given. `running.renew()` renews its lease. |

**Returns** `Promise<Response>`: `run`'s response, a replay (with `Idempotent-Replayed: true`), or a problem. **Rejects** when the store fails before `run`, so a request never runs unprotected, with `run`'s error (the key stays held until its lease runs out), or with `IdempotencyKeysOptionError` for an empty or not well-formed `scope` or `operation` (checked once the request has a key). Once `run` has a response, `handle()` returns it even if it then can't be stored or released, and reports that failure to `onError`.

Once a request with a key runs, it runs to its end. A caller that hangs up aborts its request's `signal`, and a handler that stopped halfway would have its failure stored as the answer to every retry, so `run` gets a copy whose `signal` never aborts. Use that copy rather than the request you passed in, and if the handler needs a deadline, set one of your own below `leaseMs`. A caller that hangs up while its request still waits on another ends the wait, and `handle()` rejects with its signal's reason.

A handler that may run longer than `leaseMs` renews its lease, between its steps and more often than that, with the `renew` it is given. It resolves to `false` once another request took over, or the key expired, and the handler should then stop. For a request without a key it does nothing and resolves to `true`.

The request's body must be unread: `handle()` **rejects** with `IdempotencyKeysBodyUsedError` otherwise, since it couldn't fingerprint it. It reads the whole body, so put a body-size limit before it. It reads each response whole to store it, so a streamed response is buffered before it is sent.

The fingerprint's target is the URL's path and query (`/notes?draft=1`, or `/notes` when the query is empty), without the origin or fragment. A `GET` or `HEAD` request's body is never hashed, as `fetch` can't give one a body. A named header's value must be Latin-1 (every character at most `U+00FF`), as HTTP allows: `handle()` and `computeFingerprint()` throw `IdempotencyKeysHeaderValueError` otherwise.

A named `host` is the request's `Host` header. For a request whose target is in absolute form (`POST http://host/notes`), HTTP has the server ignore the `Host` header received and take the target's authority instead ([RFC 9112, section 3.2.2](https://www.rfc-editor.org/rfc/rfc9112#section-3.2.2)), so whatever builds the `Request` must put that authority, as received and without any userinfo, in its `Host` header, for the fingerprint to match a Go server's.

#### `.begin(params)`

Claims a key. A completed request's response is replayed, and a running one is waited on (up to `waitMs`). A key on a different request is a mismatch at once, without waiting.

| Parameter     | Type          | Description                                                                        |
| ------------- | ------------- | ---------------------------------------------------------------------------------- |
| `scope`       | `string`      | Required, not empty.                                                               |
| `operation`   | `string`      | Not empty.                                                                         |
| `key`         | `string`      | The key, from `parseIdempotencyKey()`.                                             |
| `fingerprint` | `string`      | The request's hash, from `computeFingerprint()`.                                   |
| `signal`      | `AbortSignal` | Optional. Ends the wait once it aborts. A request that already holds the key runs. |

**Returns** `Promise<BeginResult>`, one of:

- `{ outcome: 'run', attempt }`: the request holds the key. End it with `attempt.respond(response)`, which resolves to `'stored'` or `'released'` (by the policy), or `'lost'` (its lease ran out and another request took over, so nothing changed), and rejects with `IdempotencyKeysResponseError` for a response a replay couldn't send (a status that isn't a whole number from 200 to 599, or a body on a `204`, `205` or `304`; the store isn't touched and the attempt still holds the key, so respond again or release it); or with `attempt.release()`, which resolves to whether it released. While it runs, `attempt.renew()` renews its lease, and resolves to `false` once another request took over, the attempt ended or the key expired.
- `{ outcome: 'replay', response }`: the stored `{ status, headers, body }`, `headers` as `[name, value]` pairs with names in lower case and repeated names kept, and `body` as bytes.
- `{ outcome: 'conflict' }`: still running after `waitMs`.
- `{ outcome: 'mismatch' }`: the key was used on a different request.

**Rejects** with `IdempotencyKeysOptionError` when `scope`, `operation` or `key` is empty or not well-formed Unicode, with the store's error, and with the `signal`'s reason once it aborts before the request holds the key.

A stored response keeps its headers except `Connection`, `Content-Length`, `Keep-Alive`, `Transfer-Encoding` and `Idempotent-Replayed`, which describe one transfer rather than the response. `begin()` returns a replay's response as stored, so send it with `Idempotent-Replayed: true` added, as `handle()` does.

### `PostgresStore`

From `idempotency-keys/postgres`, like `createTableSql` and `PostgresNotifier`.

#### `new PostgresStore({ client, table? })`

| Option   | Type                | Default              | Description                                                                                          |
| -------- | ------------------- | -------------------- | ---------------------------------------------------------------------------------------------------- |
| `client` | `PostgresQueryable` | —                    | Required. Anything with `query(text, values)` returning `{ rows, rowCount }`, as a `pg` `Pool` does. |
| `table`  | `string`            | `'idempotency_keys'` | The table, quoted as given.                                                                          |

The table name is quoted as given, so it is case-exact, can't name a schema (it is found through `search_path`), and is at most 63 bytes (Postgres's limit, past which it would silently truncate); the channel of `PostgresNotifier` follows the same rules. An empty or longer name throws `IdempotencyKeysOptionError` from the constructor and `createTableSql()`, and `PostgresNotifier.listen()` rejects with it.

A claim is one `INSERT ... ON CONFLICT` statement, so it is exclusive and durable. Every lease and expiry is measured by Postgres's `clock_timestamp()` (not `now()`, which is fixed for a transaction), so servers with drifting clocks agree on every lease, and a response that comes after its key expired isn't stored.

#### `.deleteExpired()`

Deletes every expired row. **Returns** `Promise<number>`, how many. It reads the whole table, so give a large one an index on `expires_at`.

#### `createTableSql(table?)`

The `CREATE TABLE` statement of the spec, for a migration. **Returns** `string`.

### `DynamoDbStore`

From `idempotency-keys/dynamodb`, like `createTableInput` and `updateTimeToLiveInput`.

#### `new DynamoDbStore({ connection, table? })`

| Option       | Type                 | Default              | Description                                                                                                    |
| ------------ | -------------------- | -------------------- | -------------------------------------------------------------------------------------------------------------- |
| `connection` | `DynamoDbConnection` | —                    | Required. Anything with `putItem`, `updateItem` and `deleteItem`, as the `DynamoDB` client of the AWS SDK has. |
| `table`      | `string`             | `'idempotency_keys'` | The table.                                                                                                     |

Pass the aggregated `DynamoDB` client of `@aws-sdk/client-dynamodb`, not `DynamoDBClient` (which only has `send`). The package doesn't depend on the SDK; another client works if a failed condition rejects with an error named `ConditionalCheckFailedException` carrying the item it found as `Item`, as the SDK's errors do.

```ts
import { DynamoDB } from '@aws-sdk/client-dynamodb';
import { DynamoDbStore } from 'idempotency-keys/dynamodb';

const store = new DynamoDbStore({ connection: new DynamoDB({ region: 'us-east-1' }) });
```

DynamoDB is strict, like Postgres: a claim is one conditional `PutItem`, so it is exclusive, and DynamoDB keeps it. When a claim loses, DynamoDB sends back the item that beat it, so a replay takes one request. Two things differ from the other stores:

- **The clock is each server's own.** DynamoDB has no clock a condition can read, so every write carries the server's `Date.now()`. A server whose clock runs ahead can take over a lease early, so `leaseMs` has to cover the slowest handler plus the worst clock drift between your servers.
- **An item holds at most 400 KB**, response included. Completing with a larger response rejects with DynamoDB's error, and the key stays held until its lease runs out.

#### `createTableInput(table?)` and `updateTimeToLiveInput(table?)`

The `CreateTable` input of the spec's table (the partition key `identity`, bytes, billed per request), and the `UpdateTimeToLive` input that has DynamoDB delete expired items by their `ttl` attribute. Time to Live is optional: without it, an expired item stays until a claim writes over it. Every write checks the expiry itself.

```ts
import { DynamoDB, waitUntilTableExists } from '@aws-sdk/client-dynamodb';
import { createTableInput, updateTimeToLiveInput } from 'idempotency-keys/dynamodb';

const dynamodb = new DynamoDB({ region: 'us-east-1' });
await dynamodb.createTable(createTableInput());
await waitUntilTableExists({ client: dynamodb, maxWaitTime: 60 }, { TableName: 'idempotency_keys' });
await dynamodb.updateTimeToLive(updateTimeToLiveInput());
```

### `ValkeyStore`

From `idempotency-keys/valkey`, like `ValkeyNotifier`.

#### `new ValkeyStore({ connection, prefix? })`

| Option       | Type               | Default              | Description                                                         |
| ------------ | ------------------ | -------------------- | ------------------------------------------------------------------- |
| `connection` | `ValkeyConnection` | —                    | Required. Anything with `eval(script, numKeys, ...args)`.           |
| `prefix`     | `string`           | `'idempotency_keys'` | Each key is a hash at `<prefix>:<identity>`, expiring with the key. |

`eval` must reply with bytes, so a binary body comes back as it was stored. ioredis's own `eval` decodes replies as text, so passing an ioredis client itself is a type error, and an `eval` that replies with text fails the store's first claim with `IdempotencyKeysReplyError`; send `EVAL` through `callBuffer`:

```ts
import { Redis } from 'ioredis'; // or Cluster, or iovalkey
import { ValkeyStore } from 'idempotency-keys/valkey';

const valkey = new Redis('redis://valkey:6379');
const store = new ValkeyStore({
    connection: { eval: async (...args) => valkey.callBuffer('EVAL', ...args) },
});
```

Every time is the server's `TIME`.

### `PostgresNotifier`

#### `PostgresNotifier.listen({ publisher, listener, channel? })`

Announces with `SELECT pg_notify(channel, identity)` on `publisher` (such as the store's pool), and hears with `LISTEN` on `listener`, a connection of its own (a `pg` `Client`, not a pool). One listening connection serves every waiting request of the process. `channel` defaults to `idempotency_keys`. `pg` doesn't reconnect a client that fails: the notifier reports its `error` event to the optional `onError(error)`, and waiting requests then only poll. To listen again, connect a new client and call `listen` again (then `close()` the old notifier).

**Returns** `Promise<PostgresNotifier>`, once listening. `.close()` stops listening (after the connection failed, it only stops dispatching); it never closes either connection.

### `ValkeyNotifier`

#### `ValkeyNotifier.listen({ publisher, subscriber, channel? })`

Announces with `PUBLISH channel identity` on `publisher`, and subscribes on `subscriber`, a connection of its own (on RESP2, ioredis 5's protocol or 6's with `protocol: 2`, subscribing takes it over). An ioredis `Redis` fits both, and subscribes again by itself after reconnecting; wait for it to be ready (`lazyConnect` and `await subscriber.connect()`) before listening. `channel` defaults to `idempotency_keys`.

**Returns** `Promise<ValkeyNotifier>`, once subscribed. `.close()` unsubscribes; it never closes either connection.

Either notifier works with any store; DynamoDB has none of its own. A notifier only makes waiting faster: a waiting request polls the store regardless, so one that is down or loses a message only makes waiters slower.

### Hashes and keys

- `parseIdempotencyKey(values)`: reads the key from the header's values (one per header, or already joined by `, `). A value in quotes is a Structured Field String; any other is the key as it is, and can't hold a comma, so a repeated header is always rejected. **Returns** the key, or `null` without a header. **Throws** `IdempotencyKeyHeaderError` for a repeated header, or a key that isn't 1 to 255 characters of `0x20` to `0x7E`.
- `computeIdentity({ scope, operation?, key })` and `computeFingerprint({ method, target, headers, named, body })`: the spec's SHA-256 hashes, as 64 hex characters. `headers` takes `[name, value]` pairs or a `Headers`. The method is hashed as received, except that `DELETE`, `GET`, `HEAD`, `OPTIONS`, `POST` and `PUT` are upper-cased, as `fetch` does, and a `GET` or `HEAD` request's body is never hashed. **Rejects** with `IdempotencyKeysOptionError` for a scope, operation, key, method, target or named header that isn't well-formed Unicode (a lone surrogate), rather than hash it as `U+FFFD`.
- `defaultRespondPolicy` and `problemResponse(kind)`: the defaults of `respondPolicy` and `problem`, to build on.

### Errors

Every error extends `IdempotencyKeysError`.

| Error                                  | When                                                                                                                                                                                                                                 |
| -------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `IdempotencyKeysOptionError`           | An option out of range; an empty or not well-formed (lone surrogate) scope, operation or key; a method, target or fingerprint header that isn't well-formed; or an empty or over 63-byte table or channel. Has `option` and `value`. |
| `IdempotencyKeyHeaderError`            | `parseIdempotencyKey()` can't read the header. Has `values`.                                                                                                                                                                         |
| `IdempotencyKeysHeaderValueError`      | A named header's value isn't Latin-1. Has `header` and `value`.                                                                                                                                                                      |
| `IdempotencyKeysBodyUsedError`         | `handle()` got a request whose body was already read.                                                                                                                                                                                |
| `IdempotencyKeysReplyError`            | From `idempotency-keys/valkey`: a `ValkeyStore` connection replied with text (ioredis's own `eval`).                                                                                                                                 |
| `IdempotencyKeysResponseError`         | `attempt.respond()` got a response a replay couldn't send: a status that isn't a whole number from 200 to 599, or a body on a `204`, `205` or `304`. Has `status`.                                                                   |
| `IdempotencyKeysRenewUnsupportedError` | `attempt.renew()` on a store without the optional `renew`.                                                                                                                                                                           |

## Limits

- **Responses are read whole** to be stored, so `handle()` buffers a streamed response before sending it.
- **Headers are stored in the order the response lists them.** For `handle()` that is the order of `fetch`'s `Headers`: sorted by name, repeated values joined, and repeated `Set-Cookie` kept.
- **Node.js upper-cases `query`.** Its `fetch` (undici 8 and later) normalizes the `QUERY` method in any case, as the [Fetch Standard](https://fetch.spec.whatwg.org/#concept-method-normalize) only does for `DELETE`, `GET`, `HEAD`, `OPTIONS`, `POST` and `PUT`, so on Node.js `handle()` hashes a `query` request as `QUERY`, where a Go server (and the spec) hashes `query`. Clients send it upper-case, as with every standard method.
- **A `FormData` body is rarely the same twice.** `fetch` separates its parts with a random boundary, usually a new one for each request, so a retry gets a `422`. The client has to serialize it once and send the same bytes each time, as the [docs](https://jacobley.github.io/leyman/packages/idempotency-keys/guides/identity#fingerprint) show.
- **A failover loses what the database loses.** Postgres with asynchronous replication, or a DynamoDB global table written in two Regions, can run a key again. See [Stores](https://jacobley.github.io/leyman/packages/idempotency-keys/guides/stores).
- **A proxied response must match its body.** A response from an upstream `fetch` carries the upstream's `Content-Encoding` with a body `fetch` already decoded; strip that header in `run`, or a replay sends a decoded body labeled as encoded. `handle()` doesn't strip it for you, since a handler may really send an encoded body.
