---
"idempotency-keys": minor
---

`handle()` works for requests longer than their lease, and stops waiting for callers that are gone.

- A handler gets a second argument with `renew()`, to call between its steps when it may run longer than `leaseMs`. It resolves to `false` once another request took over, so the handler should stop. Only `begin()`'s attempt could renew before. A handler that already takes an optional second argument of its own should be wrapped: `async request => handler(request)`.
- `begin()` takes a `signal` that ends its wait on a running request, and `handle()` passes the request's own. When a caller hangs up while its request waits, `handle()` rejects with the signal's reason, where it went on polling the store for up to `waitMs`. A request that holds its key still runs to its end.
