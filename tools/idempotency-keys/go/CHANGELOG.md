# idempotency-keys-go

## 0.4.0

- Breaking: `New` takes `onError` as its second argument, and `WithOnError` is gone. When a response can't be stored, its caller still gets it, but the key runs again once its lease runs out, and `onError` is the only thing that says so. It used to be ignored unless you passed one, and a nil one is now an `*OptionError`. Report the error wherever your server's errors go: `idempotencykeys.New(store, idempotencykeys.WithOnError(report))` becomes `idempotencykeys.New(store, report)`, and `idempotencykeys.New(store)` becomes `idempotencykeys.New(store, func(err error, identity string) { slog.Error("idempotency key", "identity", identity, "error", err) })`. A func that does nothing keeps ignoring it.
- `Handle` runs a request with a key to its end when its caller hangs up. Its handler used to get the caller's context, so a dropped connection canceled its work, and the `500` it answered with was stored and replayed to every retry. The handler's context now keeps the request's values but not its cancellation or deadline: a deadline set by middleware outside `Handle` no longer reaches it, so set one inside the handler. Requests without a key are unchanged.
- A claim whose answer is lost no longer holds its key until the lease runs out. A client that lost the answer and sent the claim again (the AWS SDK and valkey-go do) finds its own token and is told it has the key, where it was told another request was running, so nothing ran and every retry got a `409`. When a claim fails, for a store error or because the caller hung up, `Begin` also releases it before returning the error, waiting at most a second. A `Store` of your own whose client retries should do the first too: a claim that finds its own token in a running record is claimed.
- `Handle`'s recorder does what a server's `http.ResponseWriter` does:
  - The handler gets the headers set by middleware outside `Handle`, to add to, replace or delete. It used to start from none, so one it set twice over (`Vary`, `Cache-Control`) lost the middleware's value, and was sent twice on a replay. The headers it set or changed are stored, and a replay sends them in place of any of the same name.
  - `Write` on a `204`, `205` or `304` returns `http.ErrBodyNotAllowed` and writes nothing. The body used to be kept, so the response couldn't be stored, and the request ran again once its lease ran out.
  - A `Content-Type` the handler didn't set is detected and stored, so a TypeScript server replays it too, and a response sent without one is replayed without one.
- The Postgres notifier's `OnError` may call `Close`, which used to wait for `OnError` to return, forever.
- `Renew(r.Context())` renews the lease of the request a handler behind `Handle` or `Middleware` is running, so one that may run longer than the lease can call it between its steps. It returns false once another request took over. Only `Attempt.Renew` could, which `Handle` never gave its handler.
- `DeleteExpired` can use an index on `expires_at`, if you add one, instead of reading the whole table. It compared with `clock_timestamp()`, which no index serves, and now with `now()`. A deletion inside a long transaction leaves rows that expired since it began.
- The docs show how to claim a key, write, and store the response in one Postgres transaction, so a server that dies between its write and the stored response doesn't make a retry write twice.
- `SpecVersion` is `"1.2"`, which adds the rule for a claim sent twice to the claims of all three stores. Records are laid out as before, so servers on 1.0 and 1.1 share keys with it.

## 0.3.1

The `GET`/`HEAD` body and ASCII case changes below mean a 0.3.0 and a 0.3.1 server sharing a store disagree on those requests (a replay on one is a `422` on the other), so deploy them together. `SpecVersion` stays `"1.1"`: the spec records them as clarifications.

- `ComputeFingerprint` (and so `Handle`) never hashes a `GET` or `HEAD` request's body, as the spec now says: `fetch` can't give such a request a body, so a TypeScript server hashed an empty one where Go hashed the bytes sent.
- `New` rejects a `WithFingerprintHeaders` name that isn't UTF-8 with an `*OptionError`, as the spec hashes names as UTF-8.
- `ComputeFingerprint` (and so `Handle`) compares cases in ASCII letters only, as fetch does: a method upper-cases to one of the six normalized methods only by its ASCII letters (`poſt` stays `poſt`, where it was a `POST`), and a named header lower-cases only its ASCII letters (the Kelvin sign `K` no longer names the `k` header). Methods and header names a request can carry are ASCII, so only a server's own non-ASCII names hash differently.
- `RequestTarget` decodes a raw target's bytes as UTF-8 before removing its tabs and newlines, as the URL parser does, so a tab or newline between the bytes of an invalid sequence no longer joins them into a character (`"/\xC2\t\xAC"` is `/%EF%BF%BD%EF%BF%BD`, not `/%C2%AC`), nor splits one invalid sequence into two `U+FFFD` (`"/\r\xE2\x82"` is `/%EF%BF%BD`). net/http's server refuses a raw tab or newline in the target, so only targets from other servers change.

## 0.3.0

- The new `dynamodb` package is the spec's DynamoDB store, on the AWS SDK for Go v2: `NewStore` takes a `*dynamodb.Client` (or anything with its `PutItem`, `UpdateItem` and `DeleteItem`), and `CreateTableInput` and `UpdateTimeToLiveInput` give the requests that create its table and turn on Time to Live. It is strict, like the Postgres store, and uses the servers' clocks, so the lease has to cover clock drift between them. A response too big for a 400 KB item is an error when completing. It shares keys with the TypeScript package's `DynamoDbStore`.
- `Attempt.Renew(ctx)` renews an attempt's lease, so a request that runs longer than the lease (a job with a heartbeat) keeps its key: the lease runs out `WithLease` from the renewal, and the key expires `WithTTL` from it. It returns false when another request took over, the attempt ended or the key expired. All three built-in stores renew, through the new optional `Renewer` interface, so a `Store` a server brings still compiles; renewing on one that isn't a `Renewer` returns an error matching the new `ErrRenewUnsupported`.
- `SpecVersion` is `"1.1"`, which adds the DynamoDB layout and lease renewal. Servers on 1.0 still share a Postgres or Valkey store with it: a renewal only moves a record's lease and expiry, which they already read.

## 0.2.1

- `Handle` stores a response's headers in a fixed order: by lower-case name in byte order, as documented, and names that differ only in case (which a handler can only set by writing to the header map directly) by their bytes, instead of in whatever order the map gave them.

## 0.2.0

- `SpecVersion` is the version of the idempotency-keys specification the module implements (`"1.0"`). The specification is now versioned as `major.minor`, and servers whose implementations share a major version share keys.
- Breaking: `Attempt.Respond` with a response a replay couldn't send (a status outside 200 to 599, or a body on a `204`, `205` or `304`) returns an error matching the new `ErrUnsendableResponse` instead of `RespondRefused`, which is removed. As before, the policy isn't asked, the store isn't touched, and the attempt still holds the key. `Handle` still sends the response, and now reports the error to `WithOnError`.
- `Store` is documented as an extension point, written to the spec's new store contract, with an in-memory example store in the package docs that the tests run through every scenario.
- The Postgres store's `Release` of a key that expired (its request outlived the TTL, and nobody took over) returns false and leaves the row to `DeleteExpired`, as the Valkey store does, since an expired record counts as absent.

## 0.1.0

- First release: the Go implementation of idempotency-keys, with `net/http` middleware and the Postgres and Valkey stores and notifiers, held to the same test vectors as the TypeScript package and sharing its keys.
