---
"idempotency-keys": minor
---

A claim whose answer is lost no longer holds its key until the lease runs out.

- A database client that loses the answer to a claim sends it again (the AWS SDK and ioredis do). The second claim now finds its own token and is told it has the key, where it was told another request was running, so nothing ran and every retry got a `409`.
- When a claim fails, `begin()` and `handle()` release it before rejecting, waiting at most a second, in case the store had written it.

A store of your own should do the first too, if its client retries: a claim that finds its own token in a running record is `claimed`. `SPEC_VERSION` is `1.2`, which adds that rule to the claims of the built-in stores. Records are laid out as before, so servers on earlier versions share keys with this one.
