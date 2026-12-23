# idempotency-keys specification

Version 1.2

This document describes what every implementation of idempotency-keys does, and everything two implementations have
to agree on: the hashes, what they write to a store, and the notification that wakes a waiting request. Because both
follow it, a TypeScript server and a Go server on the same store and notifier serve one set of keys as if they were one
server. The [test vectors](./test-vectors/) pin every hash and every scenario below, and an implementation must pass
all of them against every store it ships. The [interop e2e](../../e2e/idempotency-keys-interop/) runs a server in each
language on every store and notifier, and drives them against each other.

A server may also bring its own store, written to the [store contract](#the-store-contract). Two servers interoperate
through a store only when both write the same layout: the [Postgres](#postgres), [Valkey](#valkey-or-redis) and
[DynamoDB](#dynamodb) layouts below are pinned byte for byte, so every implementation's built-in stores interoperate, while a custom store is shared
across languages only if each language implements its layout.

Status codes follow the IETF draft [The Idempotency-Key HTTP Header Field][draft] (draft 09): `400` for a key that
can't be read, `409` for a request whose key is in use, and `422` for a key reused on a different request.

[draft]: https://datatracker.ietf.org/doc/html/draft-ietf-httpapi-idempotency-key-header-09

## Requests

A request carries its key in the `Idempotency-Key` header. A request without one runs as it would without the library,
unless the server requires a key for that operation: then it is a `400`.

- **The key** is the header's value, with the values of a repeated header joined by `, ` in the order received
  ([RFC 9110, section 5.3][combining]: `fetch`'s `Headers` only ever gives them joined). A value in quotes is a
  Structured Field String ([RFC 9651, section 3.3.3][sf-string]), and the key is its content, without the quotes and
  escapes. Any other value is the key as it is, and can't contain a comma, so a repeated header is always a `400`. A key
  is 1 to 255 characters, each from `0x20` (space) to `0x7E`. Anything else is a `400`.
- **The identity** is `(scope, operation, key)`. The server gives `scope` (who is calling: a user or tenant id, never
  empty) and, optionally, `operation` (any non-empty string it picks: an OpenAPI `operationId`, a route name). With an
  operation, a key on another operation is another key. Without one, a key is one key across everything the scope
  calls, so reusing it on another endpoint is a `422`.
- **The fingerprint** is what a reused key must match: the method, the request target (the path and query, as
  received), the headers the server names, and the body.

[sf-string]: https://www.rfc-editor.org/rfc/rfc9651#section-3.3.3
[combining]: https://www.rfc-editor.org/rfc/rfc9110#section-5.3

### Encoding

Both hashes are SHA-256 over a sequence of fields. A field is its length in bytes as a 32-bit big-endian unsigned
integer, then its bytes. Strings are UTF-8, and every string hashed as UTF-8 (`scope`, `operation`, `key`, `method`,
`target` and header names) must be well-formed Unicode: no lone surrogates, or in a language whose strings are bytes,
valid UTF-8. An implementation rejects any other with its usual error for a bad input, rather than hashing it (encoding
a lone surrogate as `U+FFFD` would make it collide with a real `U+FFFD`). An absent value is the length `0xFFFFFFFF`
with no bytes, so it never equals an empty one.

```
identity    = SHA-256( field(scope) || field(operation, or absent) || field(key) )
fingerprint = SHA-256( field(method) || field(target) || uint32(count) || headers || field(body) )
headers     = for each named header, in byte order of its name: field(name) || field(value, or absent)
```

- `method` is as received, except that `DELETE`, `GET`, `HEAD`, `OPTIONS`, `POST` and `PUT` are upper-cased in any
  case, as `fetch` does when it builds a `Request` ([Fetch, normalize a method][normalize]). Other methods are
  case-sensitive (`patch` is not `PATCH`), as HTTP says ([RFC 9110, section 9.1][methods]). Case is that of ASCII
  letters only, as in `fetch`: `poſt` is not `POST`. Node.js's `fetch` (undici 8 and later) also upper-cases `query`,
  which the Fetch Standard doesn't, so there `handle()` only ever sees `QUERY`: a known runtime difference, which no
  implementation works around.
- `target` is the path and query as a WHATWG URL serializes them ([URL Standard][url]): the request's origin and
  raw target concatenated (`http://host` + `//notes`, not `//notes` resolved as a relative URL) and parsed, then its path, plus `?` and its query when the query isn't empty, without the fragment. So `/notes?` is `/notes`,
  `/a/../notes` is `/notes`, `/café` is `/caf%C3%A9`, `/a b` is `/a%20b` and `/notes\sub` is `/notes/sub`, while a
  percent-encoding already there stays as it is (`/notes/%61` is not `/notes/a`). `fetch`'s `Request.url` is already
  this; other servers parse the raw target with a WHATWG URL parser, after decoding its bytes as UTF-8 with the
  Encoding Standard's decoder (each invalid sequence one `U+FFFD`, as `TextDecoder` does), so a tab or newline the parser
  removes never joins the bytes around it into a character. An absolute-form target, whose scheme is `http`
  or `https` in any case (`http://host/notes`, which a server must accept: [RFC 9112, section 3.2.2][absolute-form]), is
  parsed alone instead, so it hashes as its origin-form does, as `Request.url` holds it.
- Header names are lower case, in ASCII letters only, as `fetch` lower-cases them (the Kelvin sign `K` is not `k`),
  and listed in byte order of their UTF-8. Each name is listed once, so `count` is the number of distinct names. A header sent more
  than once has its values joined by `, ` in the order received (as both `fetch`'s `Headers` and Go's `Header.Values`
  give them). A named header the request doesn't have is absent. A value is hashed as the bytes received; `fetch`'s
  `Headers` gives each byte as one character from `U+0000` to `U+00FF`, so it is encoded back one byte per character,
  not as UTF-8.
- A named `host` is the request's host as HTTP defines it: for an absolute-form target, the target's authority as
  received, without any userinfo (`host:8080` for `http://user@host:8080/notes`), and never the `Host` header, which a
  server must ignore then ([RFC 9112, section 3.2.2][absolute-form]); for any other target, the `Host` header. Go's
  `net/http` gives it as `Request.Host`. A server that builds a `fetch` `Request` from an absolute-form request puts
  the target's authority in its `Host` header, as `Request` has no other place for it. An absolute-form target without
  a host isn't a valid `http` URI ([RFC 9110, section 4.2.1][http-uri]), and a server rejects it.
- `body` is the raw bytes. A request without a body has an empty one, and so does a `GET` or `HEAD` request (by its
  method once normalized), whose body is never hashed: `fetch` can't give such a `Request` one, so a server that reads
  it would hash what a `fetch` server never sees.

Written out, both are lower-case hex: 64 characters.

[absolute-form]: https://www.rfc-editor.org/rfc/rfc9112#section-3.2.2
[http-uri]: https://www.rfc-editor.org/rfc/rfc9110#section-4.2.1
[normalize]: https://fetch.spec.whatwg.org/#concept-method-normalize
[methods]: https://www.rfc-editor.org/rfc/rfc9110#section-9.1
[url]: https://url.spec.whatwg.org/#concept-basic-url-parser

## Attempts

Each identity has at most one record in the store. A record is either **running** (claimed by one request, holding its
token and lease) or **completed** (holding a response). A request goes through these steps:

1. **Claim.** With no record, or one whose key has expired, the request writes a running record and runs. With a running
   record whose lease has expired and whose fingerprint matches, it takes the record over, under a new token, and runs.
   Otherwise the record stays as it is. A store that can't be reached fails the request: it never runs unprotected.
   Such a claim may have been written before it failed (its answer was lost), which would hold the key until the lease
   runs out with nothing running, so the request releases the token it claimed with before it fails, if it can.
2. **Compare.** If the record (running or completed) has another fingerprint: `422`. This comes before waiting, so a
   mismatch never waits.
3. **Wait or replay.** A completed record's response is replayed: its status, headers and body, plus the header
   `Idempotent-Replayed: true`. A running record is waited on: the request claims again whenever the notifier says the
   identity changed, and polls on its own as well, until it claims, replays, or `waitMs` runs out (a `409`).
4. **Finish.** The request that ran ends its attempt with one of:
   - **complete**: its response is stored, and replayed to every later request with the key;
   - **release**: the record is deleted, and the next request with the key runs.

   A response a replay couldn't send can't be completed (see [Stores](#stores)): ending an attempt with one is an
   error, raised before the response policy is asked and before the store is touched, so the attempt still holds the
   key, to end again with another response or release.

   Either only applies while the record still holds the request's token. One whose lease ran out and was taken over
   finds its token gone: its own caller still gets its response, but it isn't stored (the request that took over will
   store its own).

While it runs, a request may **renew** its lease: the lease runs out `leaseMs` from the renewal, and the key expires
`ttlMs` from it, as at a takeover, so a key never expires while its request renews. A request that renews regularly
(from a job's heartbeat, say) can run longer than `leaseMs`, which then only has to cover the time between renewals.
A renewal also only applies while the record holds the request's token, so one whose lease ran out still renews if
nobody took over, and one that finds its token gone learns that another request took over, and should stop.

Which responses complete and which release is up to the server, as a function of the response. The default completes
every response except a `429` (Too Many Requests, which says nothing was done). A server that knows its handlers are
transactional may release `5xx` responses too, so a retry runs again; a handler that may have partly written must not.
A request that fails before it has a response (its server crashed, or it lost its store) neither completes nor
releases: its lease runs out, and a waiting or later request takes over. One that has a response but fails to complete
or release it still sends that response to its caller, who then has no reason to retry, and reports the failure to the
server; its lease runs out the same way.

Every lease and expiry is measured on one clock that all servers agree on. The built-in stores use their own (Postgres
`clock_timestamp()`, Valkey `TIME`), so servers with drifting clocks still agree on every lease. A store without a clock
of its own may use the servers' clocks; then a server whose clock runs ahead can take over a lease early, so `leaseMs`
must cover the slowest handler plus the worst drift between servers, and a key may expire early by as much as that
drift.

### Options

| Option | Default | Meaning |
|---|---|---|
| `ttlMs` | 86 400 000 (24 hours) | How long a key lasts, from when it was last claimed or renewed. A takeover claims it again, so a key never expires while its request runs. |
| `leaseMs` | 60 000 | How long a request may run, from its claim or last renewal, before it is taken to have crashed and another may take over. Longer than the slowest handler (or, for one that renews, the longest time between renewals), so a slow request never runs twice. |
| `waitMs` | 10 000 | How long a request waits on a running one before a `409`. `0` answers at once. |

`leaseMs` must be less than `ttlMs`. Polling (how often a waiting request claims again without a notification) is up to
each implementation: it is the fallback for a lost notification, so it only affects how quickly a waiter notices.

## Stores

Each store implements these operations. `token` is 16 bytes from a cryptographically secure random source, as 32
lower-case hex characters, new for every claim and takeover. It stands for one claim of one request: an implementation
makes it itself, right before the claim, never takes it from a caller, never derives it from the request, and never uses
it for a second claim, so two requests can't have the same one. (A machine restored more than once from one memory
snapshot has to reseed its random source before serving, for this as for its TLS keys.)

- `claim(identity, fingerprint, token, leaseMs, ttlMs)` returns `claimed`, `running` with the record's fingerprint, or
  `completed` with its fingerprint and response, as in step 1. A takeover only happens with a matching fingerprint: a
  mismatch must answer `422` without disturbing the request that holds the record. A running record that already holds
  `token` is claimed again, by writing it again: the same claim was sent twice, by a client that lost the first answer
  and retried on its own, as the AWS SDKs and most Valkey clients do. Answering `running` would have a request wait for
  itself.
- `complete(identity, token, response)` stores the response if the record holds `token`, and says whether it did.
- `release(identity, token)` deletes the record if it holds `token`, and says whether it did.
- `renew(identity, token, leaseMs, ttlMs)` sets the record's lease to run out `leaseMs` from now and its key to expire
  `ttlMs` from now, if it holds `token`, and says whether it did. A store a server brings may leave it out (it was added
  in 1.1); renewing an attempt on such a store is then an error. Every built-in store implements it.

### The store contract

What any store, built in or brought by a server, must guarantee. The implementation does everything else (hashing,
waiting, the response policy, notifying), so a store only keeps records.

- **Each operation is atomic for its identity.** Two operations on one identity, from any servers, behave as if one ran
  entirely before the other: of two concurrent claims on a free key, exactly one gets `claimed`. A store gets this from a
  transaction, a single conditional write (compare-and-set), or a script the store runs alone. Operations on different
  identities don't interact.
- **A claim can be repeated.** A claim that finds its own token in a running record is `claimed`, and any other token is
  another request's. This matters for a store whose client retries on its own.
- **Reads see every completed write.** A claim that follows a `complete` or `release` (from any server) sees it. A store
  with eventually consistent reads must use its strongly consistent ones.
- **A record past its `ttlMs` counts as absent**, to every operation, from the moment it expires: a claim writes over
  it, and `complete`, `release` and `renew` find no token. Deleting it may happen later, or never. A lease or key has run out
  once its end time is reached (the end is at or before now), so a takeover at that instant succeeds.
- **Times are measured on one clock**, as in [Attempts](#attempts): the store's own, or the servers'.
- **A failure is an error, never an answer.** A store that can't be reached or can't write raises it, and the request
  fails rather than running unprotected. A store may refuse a response it can't hold (too large, say) the same way: the
  attempt is left to its lease, like one that failed before it had a response.
- **Its durability is stated.** A store that can lose a record (a cache that evicts, a failover that drops writes) lets
  a request after the loss run again, and its documentation says so, as the Valkey store's does.

A store keeps the identity, fingerprint, token and response exactly as given. How it lays them out is its own, unless
servers in more than one language share it (see the introduction).

### Responses

A response is a status (an integer from 200 to 599), headers, and a body (bytes). A `204`, `205` or `304` has an
empty body. Any other response can't be completed, as `fetch` can't build it, so a replay couldn't send it: ending an
attempt with one is an error, and the store is never asked to store it (see [Attempts](#attempts)). Headers are `[name, value]`
pairs of strings, names in lower case, in the order the server's response lists them, repeated names kept. Each byte of
a value is one character from `U+0000` to `U+00FF`, as `fetch`'s `Headers` gives it, and a replay sends each character
back as that byte, in that order, plus `Idempotent-Replayed: true`. The built-in layouts store them as a JSON array of
those pairs (so a byte `0xE9` is stored as `é`, encoded in the JSON as UTF-8). The headers a server recomputes for every
response it sends (`content-length`, `transfer-encoding`, `connection`, `keep-alive`) and any `idempotent-replayed`
are never stored.

### Postgres

Strict: a claim is a row written in a transaction, so it is exclusive and as durable as any other commit. The default.
A failover to a standby that replicates asynchronously, or a crash with `synchronous_commit = off`, loses the last commits,
and a request whose key was among them runs again.

```sql
CREATE TABLE idempotency_keys (
    identity bytea PRIMARY KEY,
    fingerprint bytea NOT NULL,
    token text,
    lease_expires_at timestamptz,
    expires_at timestamptz NOT NULL,
    status smallint,
    headers jsonb,
    body bytea
);
```

The table's name is configurable (one identifier, quoted, so case-exact, and at most 63 bytes, Postgres's limit;
no schema qualification: set the client's `search_path`); its columns are not. `identity` and `fingerprint` are the 32-byte digests. A running
row has `token` and `lease_expires_at`, and no response. A completed row has `status`, `headers` and `body`, and `token`
and `lease_expires_at` are null. A row whose `expires_at` has passed counts as no row. Postgres doesn't expire rows on
its own: run each implementation's `deleteExpired` from a scheduled job, or leave them to be overwritten.

Every time a record is claimed, read, completed, released or renewed by is Postgres's `clock_timestamp()`, the time of the statement, not `now()`, which is the time its
transaction started (a client inside a long transaction would write leases already run out). A claim is one statement:

```sql
INSERT INTO idempotency_keys (identity, fingerprint, token, lease_expires_at, expires_at)
VALUES ($1, $2, $3, clock_timestamp() + $4 * interval '1 millisecond', clock_timestamp() + $5 * interval '1 millisecond')
ON CONFLICT (identity) DO UPDATE
    SET fingerprint = excluded.fingerprint, token = excluded.token,
        lease_expires_at = excluded.lease_expires_at, expires_at = excluded.expires_at,
        status = NULL, headers = NULL, body = NULL
    WHERE idempotency_keys.expires_at <= clock_timestamp()
       OR (idempotency_keys.lease_expires_at <= clock_timestamp() AND idempotency_keys.fingerprint = excluded.fingerprint)
       OR idempotency_keys.token = excluded.token
RETURNING token
```

A returned row is a claim. No row returned means the record stays: read it to answer `running` (no `status`) or
`completed`, and claim again if the read finds no row (it was released or expired in between):

```sql
SELECT fingerprint, status, headers, body FROM idempotency_keys
WHERE identity = $1 AND expires_at > clock_timestamp()
```

Completing and releasing check the token in the statement, and that the key hasn't expired, as a Valkey key that
expired is gone:

```sql
UPDATE idempotency_keys SET status = $3, headers = $4, body = $5, token = NULL, lease_expires_at = NULL
WHERE identity = $1 AND token = $2 AND expires_at > clock_timestamp()

DELETE FROM idempotency_keys WHERE identity = $1 AND token = $2 AND expires_at > clock_timestamp()
```

Renewing has the same condition:

```sql
UPDATE idempotency_keys
SET lease_expires_at = clock_timestamp() + $3 * interval '1 millisecond', expires_at = clock_timestamp() + $4 * interval '1 millisecond'
WHERE identity = $1 AND token = $2 AND expires_at > clock_timestamp()
```

A request whose lease ran out, but that nobody took over, still completes, releases or renews: its token is still there.
`deleteExpired` is `DELETE FROM idempotency_keys WHERE expires_at <= now()`. This one compares with `now()`, as nothing is
timed from it, and Postgres can use an index on `expires_at` for it, which it can't for `clock_timestamp()`, whose value
changes from row to row. The table has no such index: without one, `deleteExpired` reads the whole table, so a table of many keys may
add one. No other statement needs it.

### Valkey (or Redis)

Lax: a claim is a key with a time to live, so a failover that loses writes or a flush forgets keys, and a request after
that runs again. Use it for deduplicating notifications or non-financial creates, never payments.

A record is a hash at `<prefix>:<identity>` (the prefix is `idempotency_keys` unless configured), expiring with the key (`PEXPIRE` of `ttlMs` at each claim and renewal). Its fields:

| Field | Value |
|---|---|
| `fingerprint` | Hex digest. |
| `token` | The holder's token, while running. |
| `lease` | When the lease runs out, in milliseconds since the epoch by the server's `TIME`, while running. |
| `status`, `headers`, `body` | The response, once completed. `headers` is the JSON array. |

Each operation is one Lua script, run with `EVAL` on one key, `KEYS[1]` the record, which every implementation sends
byte for byte (they are in the test vectors). Being one key, a record lives on one node of a cluster. Arguments are
strings, numbers in decimal:

| Script | `ARGV` | Reply |
|---|---|---|
| claim | fingerprint, token, `leaseMs`, `ttlMs` | `{'claimed'}`, `{'running', fingerprint}`, or `{'completed', fingerprint, status, headers, body}` (`status` a decimal string) |
| complete | token, status, headers, body | `1` if it stored the response, `0` if the record doesn't hold the token |
| release | token | `1` if it deleted the record, `0` if it doesn't hold the token |
| renew | token, `leaseMs`, `ttlMs` | `1` if it renewed the record, `0` if it doesn't hold the token |

`body` is binary: read the reply as bytes, not text (a client that decodes replies as UTF-8 changes a binary body).

### DynamoDB

Strict: a claim is a conditional write, so it is exclusive, and DynamoDB keeps it durably. DynamoDB has no clock a
condition can read, so every time is the server's own (`Date.now()`, `time.Now()`), sent with each request as `:now`
in milliseconds since the epoch. As [Attempts](#attempts) says, `leaseMs` must then cover the worst drift between
servers as well as the slowest handler. In a global table with eventual consistency, a claim is exclusive only in its own
Region, so every request for a key goes to one Region.

A record is one item in a table whose name is configurable (`idempotency_keys` unless configured), with the partition
key `identity` (binary) and no sort key. Its attributes:

| Attribute | Type | Value |
|---|---|---|
| `identity` | `B` | The 32-byte digest. |
| `fingerprint` | `B` | The 32-byte digest. |
| `token` | `S` | The holder's token, while running. |
| `lease_expires_at` | `N` | When the lease runs out, in milliseconds since the epoch, while running. |
| `expires_at` | `N` | When the key expires, in milliseconds since the epoch. |
| `ttl` | `N` | `expires_at` in seconds, rounded up, for DynamoDB's own expiry. |
| `status` | `N` | The response's status, once completed. |
| `headers` | `S` | The response's headers, the JSON array, once completed. |
| `body` | `B` | The response's body, once completed (empty for an empty body). |

DynamoDB's Time to Live, turned on for `ttl`, deletes expired items some time after they expire, never before, so
`deleteExpired` isn't needed. Without it, expired items stay until a claim writes over them. Reads never rely on it:
every condition checks `expires_at` itself.

Expressions name every attribute through `ExpressionAttributeNames`, `#` and the attribute's name (`#token` for
`token`), since `identity`, `token`, `status` and `ttl` are reserved words in DynamoDB. Values are `:now`, `:token`,
`:fingerprint`, and `:` and the attribute's name for a value written.

A claim is one `PutItem` of a running record (`identity`, `fingerprint`, `token`, `lease_expires_at`, `expires_at`,
`ttl`), replacing any item there, with `ReturnValuesOnConditionCheckFailure` set to `ALL_OLD`:

```
attribute_not_exists(#identity) OR #expires_at <= :now OR (#lease_expires_at <= :now AND #fingerprint = :fingerprint) OR #token = :token
```

`:token` is the claim's own, the one in the item written. A write is a claim. A failed condition returns the item it found, which is unexpired: `running` with its
`fingerprint` when it has no `status`, `completed` otherwise. So a claim is one request, with no read after it.

Completing, releasing and renewing all have the condition

```
#token = :token AND #expires_at > :now
```

and a failed condition is `false`, never an error. Completing is an `UpdateItem`:

```
SET #status = :status, #headers = :headers, #body = :body REMOVE #token, #lease_expires_at
```

Releasing is a `DeleteItem`. Renewing is an `UpdateItem`, with `:lease_expires_at` `:now` plus `leaseMs`, and
`:expires_at` (and `:ttl`, in seconds rounded up) `:now` plus `ttlMs`:

```
SET #lease_expires_at = :lease_expires_at, #expires_at = :expires_at, #ttl = :ttl
```

An item holds at most 400 KB, so a response that doesn't fit is
refused with an error when completing, which leaves the attempt to its lease.

## Notifiers

A notifier only wakes waiting requests sooner. It is never the source of truth: a waiter claims again from the store
when woken, and polls without it, so a notifier that is down or loses a message only makes waiters slower. Valkey is
never the store's source of truth through its notifier, only the Postgres store's doorbell.

After every successful `complete` and `release`, the request publishes the identity (64 hex characters) on one channel,
named `idempotency_keys` unless configured (in Postgres a quoted identifier, so case-exact, at most 63 bytes). Every server listening on it wakes its requests waiting on that identity.

- **None**: polling only.
- **Valkey pub/sub**: `PUBLISH <channel> <identity>`.
- **Postgres**: `NOTIFY` on the channel (`SELECT pg_notify($1, $2)`), heard with `LISTEN`. A notification is delivered
  when its transaction commits, after the write it announces.

Any notifier works with any store.

## Changelog

The version is `major.minor`. A major version changes something on the wire, in a store or in a hash, so servers on
different majors can't share keys. A minor version adds something an older implementation can ignore. A wording fix
changes neither. The spec's version is independent of the packages' versions, and each implementation exports the
version it implements.

### 1.2

A claim that finds its own token in a running record is `claimed`, not `running`, so a client that lost a claim's answer
and sent it again doesn't leave its request waiting for itself. This adds a condition to the Postgres claim, the Valkey
claim script and the DynamoDB claim. A request also releases a claim that failed. What a record holds is unchanged, and a
token never belongs to two requests, so servers on 1.0, 1.1 and 1.2 share keys: one on an older version only keeps the
old answer for its own claims.

### 1.1

Adds the [DynamoDB](#dynamodb) store's layout, and renewing a lease: the stores' `renew` operation (with its Postgres
statement, Valkey script and DynamoDB update). A renewal only moves a running record's lease and expiry, which a 1.0
server already reads, so 1.0 and 1.1 servers still share a Postgres or Valkey store (a 1.0 server has no DynamoDB
store).

Later clarified, without a version change, where the implementations disagreed on requests no `fetch` server can
receive: a `GET` or `HEAD` request's body is never hashed; a named `host` follows an absolute-form target's authority;
every string hashed as UTF-8 must be well-formed; method and header name case is ASCII only; and a raw target is
decoded as UTF-8 before the URL parser removes tabs and newlines.

These clarifications (2026-11, idempotency-keys-go 0.3.1) change the fingerprint of such requests for the Go
implementation, whose `net/http` server can receive them: a `GET` or `HEAD` body it used to hash, and a method or header
name with non-ASCII letters it used to case-fold. Go servers before and after 0.3.1 sharing a store disagree on those
requests only (a replay on one is a `422` on the other), so update them together. No other fingerprint changed.

### 1.0

First versioned spec. The 0.1 releases of both packages followed an earlier, unversioned spec, which had no store
contract and stored nothing (instead of raising an error) for a response a replay couldn't send.
