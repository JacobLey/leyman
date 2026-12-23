---
description: The Go implementation of idempotency-keys, with net/http middleware and the postgres, valkey and dynamodb packages, sharing keys with TypeScript servers on the same store.
---

# Go

idempotency-keys has a Go implementation, held to the same [test vectors](https://github.com/JacobLey/leyman/tree/main/tools/idempotency-keys/test-vectors) as the TypeScript package. It hashes, stores and announces keys as version 1.2 of the [specification](/packages/idempotency-keys/reference/specification) says, so a Go server and a TypeScript server on one store and notifier serve one set of keys, and either one replays, waits on, takes over or rejects the other's requests. It needs Go 1.25 or later.

```sh
go get github.com/JacobLey/leyman/tools/idempotency-keys/go@latest
```

| Package                                                         | What                                                                                   |
| --------------------------------------------------------------- | -------------------------------------------------------------------------------------- |
| `github.com/JacobLey/leyman/tools/idempotency-keys/go`          | `New`, the middleware, `Begin`, the hashes. No dependencies.                           |
| `github.com/JacobLey/leyman/tools/idempotency-keys/go/postgres` | The Postgres store and notifier, on [pgx](https://github.com/jackc/pgx) v5.            |
| `github.com/JacobLey/leyman/tools/idempotency-keys/go/valkey`   | The Valkey store and notifier, on [valkey-go](https://github.com/valkey-io/valkey-go). |
| `github.com/JacobLey/leyman/tools/idempotency-keys/go/dynamodb` | The DynamoDB store, on the [AWS SDK for Go v2](https://github.com/aws/aws-sdk-go-v2).  |

The Postgres package uses pgx rather than `database/sql`, which can't `LISTEN`.

## net/http middleware

```go
import (
	idempotencykeys "github.com/JacobLey/leyman/tools/idempotency-keys/go"
	"github.com/JacobLey/leyman/tools/idempotency-keys/go/postgres"
)

pool, _ := pgxpool.New(ctx, os.Getenv("DATABASE_URL"))
// Once, in a migration
createTable, _ := postgres.CreateTableSQL(postgres.StoreOptions{})
pool.Exec(ctx, createTable)

store, _ := postgres.NewStore(pool, postgres.StoreOptions{})
listener, _ := pgx.Connect(ctx, os.Getenv("DATABASE_URL"))
notifier, _ := postgres.Listen(ctx, pool, listener, postgres.NotifierOptions{})

// Such as a response that couldn't be stored: its caller still gets it, but a retry may run again
report := func(err error, identity string) { slog.Error("idempotency key", "identity", identity, "error", err) }
keys, _ := idempotencykeys.New(store, report, idempotencykeys.WithNotifier(notifier))

// After authentication and a body-size limit, as Handle reads the whole body to fingerprint it
mux.Handle("POST /notes", requireUser(limitBody(keys.Middleware(func(r *http.Request) idempotencykeys.HandleOptions {
	return idempotencykeys.HandleOptions{Scope: userID(r), Operation: "createNote"}
})(createNote))))
```

`keys.Middleware` takes a function giving each request's `HandleOptions` (its `Scope` from authentication that ran before it, its `Operation` from its route), and `keys.Handle(w, r, options, next)` is the same for one request. A request without an `Idempotency-Key` header runs as usual, unless `Required` is set.

Besides the statuses of the TypeScript package, `Handle` answers two of its own, as it can't reject the way `handle()` does:

| Status | When                                                                                                |
| ------ | --------------------------------------------------------------------------------------------------- |
| `400`  | The `Idempotency-Key` header can't be read, or the operation requires one and the request has none. |
| `409`  | A request with the key is still running, and waiting for it ran out.                                |
| `422`  | The key was used on a different request.                                                            |
| `413`  | The body is over an `http.MaxBytesReader` limit set before it.                                      |
| `500`  | The store failed before the request ran, so it never runs unprotected.                              |

`WithProblem` changes the answer to the first three, and `WithErrorHandler` to the last two.

A request with a key runs to its end once it starts, even if [its caller hangs up](/packages/idempotency-keys/guides/responses#callers-that-hang-up): the handler's context has the values of the request's own, but not its cancellation or deadline, including one set by middleware outside this one. Set a deadline inside the handler if it needs one.

`next` writes to a recorder, so its response is buffered and only sent once it returns. That means it can't flush, hijack the connection, or send informational (`1xx`) responses. In everything else the recorder does what a server's writer does: `next` can change the headers set by middleware before it, a body on a `204`, `205` or `304` is refused with `http.ErrBodyNotAllowed`, and a `Content-Type` it doesn't set is detected.

Only the headers `next` set or changed are stored. The ones set by middleware before it (a request id, CORS) aren't, so a replay has its own, and the stored ones are sent in place of any of the same name.

## One transaction with your writes

A server that dies after its handler commits, and before the response is stored, leaves a key that a retry runs again. When the handler writes to the same Postgres database, commit both at once: `postgres.NewStore` takes a `pgx.Tx`, so the claim, the handler's writes and the stored response are one transaction. Use `Begin` rather than the middleware, which sends the response before you could commit:

```go
var response idempotencykeys.StoredResponse

// Commits when the function returns nil, and otherwise rolls back
err := pgx.BeginFunc(ctx, pool, func(tx pgx.Tx) error {
	// A duplicate waits on the first request's row, in Postgres, so this bounds its wait
	if _, err := tx.Exec(ctx, "SET LOCAL lock_timeout = '10s'"); err != nil {
		return err
	}
	store, err := postgres.NewStore(tx, postgres.StoreOptions{})
	if err != nil {
		return err
	}
	keys, err := idempotencykeys.New(store, report)
	if err != nil {
		return err
	}
	result, err := keys.Begin(ctx, params)
	if err != nil {
		return err
	}

	switch result.Outcome {
	case idempotencykeys.OutcomeReplay:
		response = *result.Response
		return nil
	case idempotencykeys.OutcomeConflict:
		return errConflict // a 409
	case idempotencykeys.OutcomeMismatch:
		return errMismatch // a 422
	}

	// Writes through tx. An error rolls everything back, the key included, so a retry runs again
	response, err = createOrder(ctx, tx)
	if err != nil {
		return err
	}
	_, err = result.Attempt.Respond(ctx, response)
	return err
})
// Send the response only now, once err says it is committed
```

What that changes, and what it doesn't cover, is in [Stores](/packages/idempotency-keys/guides/stores#one-transaction-with-your-writes). The [test](https://github.com/JacobLey/leyman/blob/main/tools/idempotency-keys/go/postgres/transaction_test.go) dies after its write, and checks that there is one order in the end.

## Valkey

```go
import valkeystore "github.com/JacobLey/leyman/tools/idempotency-keys/go/valkey"

client, _ := valkey.NewClient(valkey.ClientOption{InitAddress: []string{"valkey:6379"}})
notifier, _ := valkeystore.Listen(ctx, client, valkeystore.NotifierOptions{})
keys, _ := idempotencykeys.New(valkeystore.NewStore(client, valkeystore.StoreOptions{}), report, idempotencykeys.WithNotifier(notifier))
```

The store runs the specification's Lua scripts with `EVAL`, one key each, so it works on a cluster. The notifier subscribes on a connection it takes from the client (`Dedicate`) until `Close`. As in TypeScript, either notifier works with either store, and the [Stores](/packages/idempotency-keys/guides/stores#choosing) advice holds too. Valkey can forget a key on a failover, so use Postgres or DynamoDB for payments.

## DynamoDB

```go
import dynamodbstore "github.com/JacobLey/leyman/tools/idempotency-keys/go/dynamodb"

client := dynamodb.NewFromConfig(cfg)
// Once, in a migration or your infrastructure code
options := dynamodbstore.StoreOptions{}
if _, err := client.CreateTable(ctx, dynamodbstore.CreateTableInput(options)); err != nil {
	return err
}
// A new table takes a few seconds to be ACTIVE, and UpdateTimeToLive fails on one still CREATING
table := &dynamodb.DescribeTableInput{TableName: dynamodbstore.CreateTableInput(options).TableName}
if err := dynamodb.NewTableExistsWaiter(client).Wait(ctx, table, 5*time.Minute); err != nil {
	return err
}
if _, err := client.UpdateTimeToLive(ctx, dynamodbstore.UpdateTimeToLiveInput(options)); err != nil {
	return err
}

keys, _ := idempotencykeys.New(dynamodbstore.NewStore(client, dynamodbstore.StoreOptions{}), report)
```

`NewStore` takes a `*dynamodb.Client`, or anything with its `PutItem`, `UpdateItem` and `DeleteItem`. It works as the TypeScript `DynamoDbStore` does, on the same table: a claim is one conditional `PutItem`, so the store is strict, and it uses each server's clock, so the lease has to cover the worst drift between servers as well as the slowest handler. `CreateTableInput` and `UpdateTimeToLiveInput` give the requests that create the table (partition key `identity`, binary, billed on demand) and turn on Time to Live for `ttl`, which only cleans up expired items: the store never relies on it. A response that doesn't fit in a 400 KB item makes `Complete` return DynamoDB's error, and the key is left to its lease. There is no DynamoDB notifier, so pair it with the Valkey or Postgres one, or let waiting requests poll.

## Options

`New(store, onError, ...Option)` takes the TypeScript options that have a default as functions. `onError` has none, as nothing else says that a response couldn't be stored:

| TypeScript           | Go                                 |
| -------------------- | ---------------------------------- |
| `notifier`           | `WithNotifier(Notifier)`           |
| `ttlMs`              | `WithTTL(time.Duration)`, 24 h     |
| `leaseMs`            | `WithLease(time.Duration)`, 60 s   |
| `waitMs`             | `WithWait(time.Duration)`, 10 s    |
| `respondPolicy`      | `WithRespondPolicy(RespondPolicy)` |
| `fingerprintHeaders` | `WithFingerprintHeaders(names...)` |
| `problem`            | `WithProblem(ProblemWriter)`       |

Durations are whole milliseconds, as the specification's are. `New` returns an `*OptionError` (matching `ErrOption`) for one that isn't, for a nil store or `onError`, or for a lease not below the TTL. An empty name (`Operation`, a table, prefix or channel) means none or the default.

To release `5xx` responses as well as `429`:

```go
keys, _ := idempotencykeys.New(store, report, idempotencykeys.WithRespondPolicy(func(r idempotencykeys.StoredResponse) idempotencykeys.Action {
	if r.Status == 429 || r.Status >= 500 {
		return idempotencykeys.ActionRelease
	}
	return idempotencykeys.ActionComplete
}))
```

## Without net/http

`keys.Begin(ctx, BeginParams)` is the flow of [`begin()`](/packages/idempotency-keys/guides/other-frameworks). Parse the key with `ParseKey` (`""` without a header), hash the request with `ComputeFingerprint`, passing the target through `RequestTarget(rawTarget)`, and switch on the result's `Outcome` (`OutcomeRun`, `OutcomeReplay`, `OutcomeConflict`, `OutcomeMismatch`). End a run with `Attempt.Respond(ctx, StoredResponse)` or `Attempt.Release(ctx)`.

`Respond` returns an error matching `ErrUnsendableResponse` for a response a replay couldn't send (a status outside 200 to 599, or a body on a `204`, `205` or `304`), before asking the policy or touching the store, so the attempt still holds the key to respond again or release. `Handle` sends such a response to its caller anyway and reports the error to `onError`.

A run that can outlast the lease, such as a job, keeps its key with `Attempt.Renew(ctx)`, called more often than the lease runs out (from a heartbeat, say), as `renew()` is in TypeScript. The lease then runs out `WithLease` from the renewal and the key expires `WithTTL` from it, so the lease only has to cover the time between renewals. It returns `false` once the attempt no longer holds the key (another request took over, the attempt ended, or the key expired), and the run should stop, as its response won't be stored. Behind the middleware, a handler renews its own request's lease with `idempotencykeys.Renew(r.Context())`, between its steps. It returns `true` for a request without a key, which has no lease.

```go
renewed, err := result.Attempt.Renew(ctx)
if err == nil && !renewed {
	return // another request took over
}
```

## Writing a store

`New` takes any `Store` (`Claim`, `Complete`, `Release`), so records can live somewhere other than Postgres, Valkey or DynamoDB. Renewing is optional: a store that also has `Renew` (the `Renewer` interface) can renew attempts, and on one without it `Attempt.Renew` returns an error matching `ErrRenewUnsupported`. A store that wraps another has to forward `Renew` itself, since embedding the `Store` interface hides it. A store written to the specification's [store contract](https://github.com/JacobLey/leyman/blob/main/tools/idempotency-keys/SPEC.md#the-store-contract) works with everything else: each operation is atomic for its identity, an expired record counts as absent, a takeover needs a matching fingerprint, `Complete` and `Release` check the token, and a failure is an error, never an answer. A store without a clock of its own may use the servers', with the lease covering the worst drift between them too. Its layout is its own, so a TypeScript server shares it only if it implements the same one.

The module's [`example_test.go`](https://github.com/JacobLey/leyman/blob/main/tools/idempotency-keys/go/example_test.go) has an in-memory store written to the contract, which the tests run through every scenario of the test vectors, and which the package docs show as the `Store` example.

## Differences from TypeScript

The two agree on every hash and every record. Where Go's HTTP types differ from `fetch`'s, the Go implementation makes up for it:

- The request target is hashed as a WHATWG URL serializes it, as TypeScript gets it from `Request.url`. `RequestTarget` parses `r.RequestURI` with the URL Standard's rules, so `/a/../notes` and `/notes` are one request, `/café` is `/caf%C3%A9`, and an absolute-form target (`http://host/notes`) hashes as its path. A request whose `RequestURI` is empty (built for a handler, not read by a server) is hashed by `r.URL.RequestURI()`, which Go has already escaped its own way. `RequestTarget` never fails, so it gives a target for some raw targets the URL Standard can't parse (an absolute-form target with a host it rejects), where a TypeScript server can't build a `Request`: matching it there would take the URL Standard's host parser, IDNA included.
- Go strings are bytes, so a header value is hashed and stored as the bytes received, where TypeScript reads each byte as one character. `ComputeIdentity` and `ComputeFingerprint` return no error, so a direct caller must pass UTF-8, as the spec requires, where TypeScript's hash functions reject a string that isn't well-formed. `Begin` and `Handle` only hash checked ones.
- Go moves `Host` out of the request's headers, so `Handle` takes it from `r.Host` when it is a fingerprint header: for an absolute-form target, the target's authority, as RFC 9112 says.
- Go's `http.Header` is a map, so a response's headers are stored by name, in byte order of their lower-case names, each name's values in order.

The [interop e2e](/packages/idempotency-keys/reference/specification#interop) runs a server in each language against the other on every store and notifier.

Version 0.3.1 follows the specification's later clarifications, on requests a `fetch` server can't receive but a `net/http` one can: a `GET` or `HEAD` body is no longer hashed, and method and header names change case only in their ASCII letters. Those requests get a different fingerprint than they did, so Go servers before and after 0.3.1 sharing a store disagree on them (a replay on one is a `422` on the other). Update them together. No other fingerprint changed.

The full API is in the [README](https://github.com/JacobLey/leyman/tree/main/tools/idempotency-keys/go) and the package docs (`go doc`), and versions are in its [changelog](https://github.com/JacobLey/leyman/blob/main/tools/idempotency-keys/go/CHANGELOG.md).
