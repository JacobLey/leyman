---
description: Which responses idempotency-keys stores and which free the key, the trade-off of releasing 5xx responses, what happens to a request that crashes, and what a replay sends.
---

# Which responses are stored

The request that holds a key ends its attempt with its response, and `respondPolicy`, a function of the response, decides how. To **complete** is to store the response and replay it to every later request with the key, until the key expires (`ttlMs`, 24 hours by default). To **release** is to delete the record, so the next request with the key runs.

## The default policy

`defaultRespondPolicy` stores every response except a `429` (Too Many Requests), which says nothing was done.

That includes a `5xx`. A handler that failed halfway may have written something, and running it again could write it twice, so a retry gets the same `500` back. So does a `4xx`: a retry of a request your handler rejected gets the same rejection back.

## Releasing 5xx responses

If your handlers are transactional, so a `5xx` means nothing was written, release them too, and a retry runs again:

```ts
import type { IdempotencyStore } from 'idempotency-keys';

declare const store: IdempotencyStore;
declare const report: (error: unknown) => void;
// ---cut---
import { IdempotencyKeys } from 'idempotency-keys';

const keys = new IdempotencyKeys({
    store,
    respondPolicy: ({ status }) => (status === 429 || status >= 500 ? 'release' : 'complete'),
    onError: report,
});
```

A handler that may have partly written must not release, because the retry would write again.

## Callers that hang up

A caller that gives up waiting closes its connection, and most servers then abort the request: its `signal` in TypeScript, its context in Go. A handler that stops there may have written half of its work, and its failure would be stored as the answer to the retry that is probably on its way.

So a request with a key runs to its end once it starts. `handle()` gives your handler a copy of the request whose `signal` never aborts, and Go's middleware a context that is never canceled. The response is stored, and the retry gets it. A caller that hangs up while its request is only waiting on another one ends that wait, since it isn't running anything. Read the request from the handler's own argument, not from the one passed to `handle()`, and if the handler needs a deadline, set one inside it, below `leaseMs`.

## Requests that never answer

A request that fails before it has a response (its server crashed, or the handler threw) neither completes nor releases. Its claim is a lease (`leaseMs`, 60 seconds by default), and once that runs out, a waiting or later request with the same key and fingerprint takes over and runs.

That is what you want for a request that died before it wrote anything. One that died after its write, and before its response was stored, runs again too, and writes twice. If the write is in Postgres, commit it and the key [in one transaction](/packages/idempotency-keys/guides/stores#one-transaction-with-your-writes), and that can't happen. Otherwise, make the write one that is safe to repeat, such as an insert under a unique id made from the key.

So set `leaseMs` above your slowest handler, or have a request that runs longer renew its lease, more often than `leaseMs`. `handle()` gives your handler a `renew()` to call between its steps:

```ts
import type { IdempotencyKeys } from 'idempotency-keys';

declare const keys: IdempotencyKeys;
declare const request: Request;
declare const scope: string;
declare const readBatches: (request: Request) => Promise<readonly string[]>;
declare const importBatch: (batch: string) => Promise<void>;
// ---cut---
await keys.handle(request, { scope }, async (req, { renew }) => {
    for (const batch of await readBatches(req)) {
        await importBatch(batch);
        if (!(await renew())) {
            throw new Error('Another request took over this import');
        }
    }
    return new Response(null, { status: 204 });
});
```

It resolves to `false` once another request took over, so the handler should stop. With `begin()`, `attempt.renew()` does the same, from a heartbeat, say.

A request that runs longer than its lease without renewing can be taken over and run twice. Its own caller still gets its response, but it isn't stored, since the request that took over will store its own.

`handle()` rejects with the handler's error, so your framework answers as it would without the library, and the key stays held until the lease runs out.

## When storing fails

A request that has a response but fails to store or release it (the store went away) still sends that response to its caller, who then has no reason to retry. `handle()` reports the failure to `onError`, and the key is held until its lease runs out. A retry after that runs again, and `onError` is the only thing that says so, which is why it is required.

A store that fails before the request runs fails the request. `handle()` rejects, and the handler doesn't run unprotected. The store may have written the claim and lost only its answer, so the key is released first, if the store answers within a second, and a retry can run at once.

## What a replay sends

A replay has the stored status, headers and body, plus `Idempotent-Replayed: true`. The headers are kept in the order the response lists them (for `handle()`, the order of `fetch`'s `Headers`: sorted by name, repeated values joined, and repeated `Set-Cookie` kept), except those a server recomputes for every response it sends: `Connection`, `Content-Length`, `Keep-Alive` and `Transfer-Encoding`, and any `Idempotent-Replayed` of its own.

- `handle()` reads each response whole to store it, so a streamed response is buffered before it is sent.
- A response proxied from an upstream `fetch` carries the upstream's `Content-Encoding` with a body `fetch` already decoded. Strip that header in the handler, or a replay sends a decoded body labeled as encoded. `handle()` doesn't strip it, since a handler may really send an encoded body.
- A response a replay couldn't send can't be stored: a status that isn't a whole number from 200 to 599, or a body on a `204`, `205` or `304`. `respond()` rejects with `IdempotencyKeysResponseError` before asking the policy or touching the store, so the attempt still holds the key, and can respond again or release. In `handle()` only a handler that returns `Response.error()` (status 0) meets one: the network error is still sent, the error goes to `onError`, and the key is left to its lease.
