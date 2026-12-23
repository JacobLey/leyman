# idempotency-keys

## 0.4.0

### Minor Changes

- 955c89a: Breaking: `onError` is required. When a response can't be stored, its caller still gets it, but the key runs again once its lease runs out, and `onError` is the only thing that says so. It used to be ignored unless you passed one.
  
  Report the error wherever your server's errors go:
  
  ```diff
  -new IdempotencyKeys({ store })
  +new IdempotencyKeys({ store, onError: error => console.error(error) })
  ```
  
  `onError: () => {}` keeps ignoring it.
- 7fe8e7d: `handle()` works for requests longer than their lease, and stops waiting for callers that are gone.
  
  - A handler gets a second argument with `renew()`, to call between its steps when it may run longer than `leaseMs`. It resolves to `false` once another request took over, so the handler should stop. Only `begin()`'s attempt could renew before. A handler that already takes an optional second argument of its own should be wrapped: `async request => handler(request)`.
  - `begin()` takes a `signal` that ends its wait on a running request, and `handle()` passes the request's own. When a caller hangs up while its request waits, `handle()` rejects with the signal's reason, where it went on polling the store for up to `waitMs`. A request that holds its key still runs to its end.
- f6caa13: A claim whose answer is lost no longer holds its key until the lease runs out.
  
  - A database client that loses the answer to a claim sends it again (the AWS SDK and ioredis do). The second claim now finds its own token and is told it has the key, where it was told another request was running, so nothing ran and every retry got a `409`.
  - When a claim fails, `begin()` and `handle()` release it before rejecting, waiting at most a second, in case the store had written it.
  
  A store of your own should do the first too, if its client retries: a claim that finds its own token in a running record is `claimed`. `SPEC_VERSION` is `1.2`, which adds that rule to the claims of the built-in stores. Records are laid out as before, so servers on earlier versions share keys with this one.

### Patch Changes

- 9cf80d5: `handle()` runs a request with a key to its end when its caller hangs up. `run` used to get the caller's own request, so a dropped connection aborted its `signal`, and the failure a handler answered with was stored and replayed to every retry. It now gets a copy whose `signal` never aborts, with its body unread. Read the request from `run`'s argument, not the one passed to `handle()`. In Hono, assign it to `c.req.raw` before `next()`.
- 3c0cb31: `PostgresStore`'s `deleteExpired()` can use an index on `expires_at`, if you add one, instead of reading the whole table. It compared with `clock_timestamp()`, which no index serves, and now with `now()`. A deletion inside a long transaction leaves rows that expired since it began.
  
  The README and docs now say plainly that a server that dies after its handler's write, and before the response is stored, makes a retry write twice. The docs show how to claim the key, write, and store the response in one Postgres transaction, so that can't happen. They also cover what a database failover loses, DynamoDB global tables, retried `FormData` bodies, and Hono turning a handler's error into a stored `500`.

## 0.3.2

### Patch Changes

- 104df4e: The README says that `handle()` and `begin()` reject with `IdempotencyKeysOptionError` for an empty or not well-formed scope, operation or key, that an empty or over 63-byte Postgres table or channel name throws (or rejects) with it, that a replay's header names are lower case, and lists `DynamoDbStore` among the stores `store` takes.
- c3c7d59: The README's "Without fetch" example used `return` at the top level of a module, which doesn't compile; it is now the body of a function. Type-check the README's examples against the package's types.
- 46bec35: `package.json` `types` names the declaration file (`.d.ts`), rather than the JavaScript file beside it. TypeScript resolved both to the same declarations, so nothing changes for consumers.

## 0.3.1

### Patch Changes

- 4de8746: - `computeFingerprint()` (and so `handle()`) changes the case of ASCII letters only in methods and named headers, as `fetch` does, and orders named headers by their UTF-8 bytes. Only a server's own non-ASCII names hash differently.
  - `computeIdentity()` and `computeFingerprint()` reject input that isn't well-formed Unicode (a lone surrogate) with `IdempotencyKeysOptionError`. `new IdempotencyKeys()` rejects such a `fingerprintHeaders` name.
  - `computeFingerprint()` never hashes a `GET` or `HEAD` request's body.
  - `ValkeyStore`: passing an ioredis client itself is a type error, and a connection replying with text fails the first claim with `IdempotencyKeysReplyError`.

## 0.3.0

### Minor Changes

- 7b4a096: Add a DynamoDB store, `DynamoDbStore` from `idempotency-keys/dynamodb`, with `createTableInput()` and `updateTimeToLiveInput()` for its table. It takes the `DynamoDB` client of `@aws-sdk/client-dynamodb` and adds no dependency. Its layout is the one of spec 1.1, so it shares keys with the Go package's DynamoDB store. Its times come from each server's clock, so `leaseMs` must cover clock drift between servers, and an item holds at most 400 KB, so a larger response fails to complete.
  
  Add lease renewal, also from spec 1.1: `attempt.renew()` moves the lease to run out `leaseMs` from now and the key to expire `ttlMs` from now, so a long request (a job with a heartbeat) keeps its key while `leaseMs` only covers the time between renewals. It resolves to `false` once the attempt no longer holds the key (another request took over, it ended, or the key expired). `IdempotencyStore` gains an optional `renew(params)`, which every built-in store implements; on a store without it, `attempt.renew()` rejects with `IdempotencyKeysRenewUnsupportedError`.

## 0.2.0

### Minor Changes

- d072893: Bring your own store. The specification now states the store contract that any `IdempotencyStore` must keep (atomic per identity, reads see every completed write, an expired record is absent, one clock, failures reject, durability stated), and the docs walk through an in-memory store that keeps it.
  
  Breaking changes:
  
  - The Postgres and Valkey adapters moved to subpath exports. Import `PostgresStore`, `PostgresNotifier`, `createTableSql` and their types from `idempotency-keys/postgres`, and `ValkeyStore`, `ValkeyNotifier` and their types from `idempotency-keys/valkey`. `IdempotencyKeysReplyError`, which only `ValkeyStore` throws, moved with it. The root `idempotency-keys` keeps the protocol, `handle()`, the hashes, the other errors and the interfaces.
  - `attempt.respond()` with a response a replay couldn't send (a status that isn't a whole number from 200 to 599, or a body on a `204`, `205` or `304`) rejects with the new `IdempotencyKeysResponseError` instead of resolving to `'refused'`, which is gone from `RespondResult`. It still rejects before the policy or the store, so the attempt holds the key. `handle()` reports it to `onError` and returns the response, as for a store failure.
  
  `PostgresStore`'s `release` now returns `false` for a record past its `ttlMs`, as `ValkeyStore`'s already did.
  
  `handle()` sends a handler's `Response.error()` as a network error, instead of rejecting with a `RangeError` when it rebuilt the response.
- 822e6e2: Export `SPEC_VERSION`, the version of the language-independent specification the package implements (`'1.0'`). The specification is now versioned as `major.minor`: implementations that share a major version share keys (idempotency-keys) or buckets (constant-consistent-hash).

## 0.1.2

### Patch Changes

- 0d51717: Hash a `^` in the request path as `%5E` on every Node.js version. The WHATWG URL serialization encodes it, but Node.js 22.12's `URL` doesn't, so the same request hashed differently on the lowest supported Node.js than on newer ones.

## 0.1.1

### Patch Changes

- 1e6aa0a: Rewrite the README introduction to explain the problem before the package, and simplify the description.

## 0.1.0

### Minor Changes

- 6580fbb: First release: `Idempotency-Key` handling for HTTP writes. A request with a key runs once across every instance on the same store; a duplicate waits for it (or gets a `409`), a retry replays its response, and a key reused on a different request is a `422`. `handle()` works over fetch's `Request` and `Response`, and `begin()` with any framework. Stores on Postgres (strict) or Valkey (lax), and notifiers through Postgres `LISTEN`/`NOTIFY` or Valkey pub/sub, all taking your own clients. Hashes, rows and notifications follow the language-independent idempotency-keys spec.

### Patch Changes

- cac2408: Point the package's homepage at its new docs site pages, which have guides and the full reference, and link them from the README.
