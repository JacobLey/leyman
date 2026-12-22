---
"idempotency-keys": patch
---

`handle()` runs a request with a key to its end when its caller hangs up. `run` used to get the caller's own request, so a dropped connection aborted its `signal`, and the failure a handler answered with was stored and replayed to every retry. It now gets a copy whose `signal` never aborts, with its body unread. Read the request from `run`'s argument, not the one passed to `handle()`. In Hono, assign it to `c.req.raw` before `next()`.
