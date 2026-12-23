# e2e-idempotency-keys-interop

Drives a TypeScript server and a Go server on idempotency-keys against each other, on one store and notifier, and checks they serve one set of keys.

The [specification](../../tools/idempotency-keys/SPEC.md) says that servers in both languages, on the same store and notifier, serve one set of keys as if they were one server. The test vectors check each implementation's hashes and store operations separately. This package checks the two together, end to end: it runs both servers as child processes and sends every request across from one to the other.

The servers are the same small app in each language: the TypeScript one, [`test/server/server.ts`](./test/server/server.ts), on `handle()`, and the Go one, [`e2e/idempotency-keys-interop-go`](../idempotency-keys-interop-go/), on `Keys.Middleware`. Both read the same environment variables (store, notifier, table, key prefix, channel, lease and wait, and DynamoDB's endpoint, certificate authority, region and keys), and the driver passes them only those, none of its own environment. Neither builds its DynamoDB client from the SDK's default chain, so a developer's `AWS_PROFILE` or `~/.aws/config` can't change where it connects or how it signs. They answer every path and method with `{"server":"<language>","run":<n>}` (`n` counting the handler's runs for the `x-scope` header's scope), after sleeping for `x-delay-ms` and with the status in `x-status`, when a request sends those headers. Neither header is part of the fingerprint, so a retry of the same request can ask for another status.

## Matrix

Every case runs on each combination, in both directions (TypeScript first then Go, and Go first then TypeScript):

| Store    | Notifiers              |
| -------- | ---------------------- |
| Postgres | Postgres, Valkey, none |
| Valkey   | Valkey, none           |
| DynamoDB | Valkey, none           |

DynamoDB isn't paired with the Postgres notifier: notifiers don't depend on the store, and the Postgres store already runs with it.

Each combination and direction gets two servers, with a Postgres database (from [`pg-dolly`](../../tools/pg-dolly/), holding the library's `createTableSql()` table), a Valkey key prefix and a channel of their own. Its tests share them, and stay apart by scope: each uses a new one, which every key is under and by which the servers count their runs. Only the test that kills a server starts two of its own. DynamoDB has one table for the whole run, on one [AWS Emulator](https://github.com/aws/aws-emulator) the tests start, since a new table takes a few seconds to be ready, as on AWS. Tests share it safely for the same reason.

## Cases

- One server runs a request, and the other replays it with the first server's body and `Idempotent-Replayed: true`, without running the handler.
- A duplicate sent to the other server while the first request runs waits, and gets the same response. Both implementations poll at 0, 50, 150, 350 and 750 ms after a request arrives, and the first request completes about 450 ms after the duplicate arrives, so polling alone would answer some 300 ms after it. With a notifier, the duplicate must answer within 150 ms of the first request, which only a notification can do. Without one, it answers by polling.
- A duplicate whose wait (1 s) runs out while the first request still holds its lease (1.5 s) gets a `409`.
- The same key with another body, sent to the other server, gets a `422`.
- When the first server is killed (`SIGKILL`) mid-request, the other server runs the request once the lease runs out (300 ms, on these two servers).
- A `429` on one server frees the key, and a retry on the other runs again.
- A target sent raw to one server and normalized to the other is one request (`/a/../notes` and `/notes`, a backslash, `%2e` dot segments, an absolute-form target, non-ASCII paths), picked from the test vectors, while `/notes/%61` and `/notes/a` are two (`422`).

Requests go over a raw socket rather than `fetch`, which would normalize the target before sending it. Node's HTTP parser rejects a raw non-ASCII byte in the target with a `400` before the server sees it, while Go's accepts it. So the raw form of those targets only goes to the Go server, and the test checks that the TypeScript server answers `400`.

## Differential tests

The cases above agree on the inputs someone thought of. [`differential.spec.ts`](./test/integration/differential.spec.ts) generates them instead, with [fast-check](https://www.npmjs.com/package/fast-check), and runs each on three things that must give the same answer: the TypeScript implementation, the Go one (through the `differential` command of [`e2e/idempotency-keys-interop-go`](../idempotency-keys-interop-go/), one long-lived process reading a case per line), and a model of the spec written in [`test/helpers/differential.ts`](./test/helpers/differential.ts) from the spec alone. The model parses targets with [`whatwg-url`](https://www.npmjs.com/package/whatwg-url), the URL Standard's reference implementation, since the spec defines a target by the URL Standard rather than by Node's `URL`.

- **Targets**: raw bytes, mostly the ones the URL Standard treats specially (dot segments in every encoding, backslashes, each percent-encode set, controls, malformed percent-encodings and UTF-8), against Go's `RequestTarget` and the fingerprint `handle()` hashes.
- **Keys**: `Idempotency-Key` values, including Structured Field Strings, lengths around 255, repeated headers and bytes outside `0x20` to `0x7E`.
- **Identities** and **fingerprints**: the public hash functions, with any methods and header names a server could pass.
- **Requests**: whole requests, each read as its server reads it: written out as HTTP/1.1 and read back by net/http's `ReadRequest` for Go, and built as the interop server builds a `Request` for TypeScript, then handled on a store that records the claim.

Seeds are fixed, so `test` always checks the same few thousand cases of each, plus requests pinned from earlier hunts. A case one side never receives (net/http's parser refuses the request, `fetch` can't build it, or the URL Standard can't parse the target, where the spec has no target to hash) isn't compared. An input the spec doesn't hash (a scope or method that isn't well-formed Unicode) must be rejected by the TypeScript hash functions, while Go's return no error, so Go is left out of those (its `Begin` rejects such a part, and its server only hashes well-formed ones).

Like the interop server, the TypeScript side builds a request as a server must: it drops a `GET` or `HEAD` body, which `fetch` can't carry (and the spec never hashes), and puts an absolute-form target's authority in the `Host` header, as RFC 9112 has a server take it. One difference is left out, as it's Node.js's rather than the libraries': `QUERY` in any case but upper, which Node.js's `fetch` upper-cases, as the Fetch Standard only does for six other methods, so `handle()` never sees it as received. A named `Host` on an absolute-form target is only compared when net/http and the URL Standard read its authority alike (`//`, then no backslash).

## Running

```sh
nx run @leyman/e2e-idempotency-keys-interop:test
```

It needs the `postgres` and `valkey` sidecars, `aws-emulator` on `PATH` (the devcontainer and Dagger's test container install it), and Go, as `test` builds the Go server and the differential command first (`go build` into the gitignored `bin/`, in `before` hooks). It runs in about a minute, most of it waiting on leases and waits.

It is not published, and has no source of its own, only tests and the server they run.
