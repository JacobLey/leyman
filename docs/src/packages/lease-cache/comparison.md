---
description: lease-cache, BentoCache, cache-manager and cachified run through the same scenarios on Valkey every night
---

# Comparison

Every night, a [workflow](https://github.com/JacobLey/leyman/blob/main/.github/workflows/comparison-report.yml) runs lease-cache and the top read-through caches for Node.js through the same scenarios on Valkey, and this page shows the latest report:

- [BentoCache](https://bentocache.dev), with its Redis driver on ioredis.
- [cache-manager](https://github.com/jaredwray/cacheable/tree/main/packages/cache-manager), with a Keyv store from `@keyv/redis`.
- [cachified](https://github.com/epicweb-dev/cachified) (`@epic-web/cachified`), with `cachified-redis-adapter` on node-redis.

Each library is [set up](https://github.com/JacobLey/leyman/blob/main/e2e/lease-cache-comparison/src/libraries.ts) as its documentation shows, with Valkey as its only store, which is the tier lease-cache covers. An instance stands for one process: it has its own connection and its own cache object, so whatever a library merges in memory stays within that instance. Each [scenario](https://github.com/JacobLey/leyman/blob/main/e2e/lease-cache-comparison/src/scenarios.ts) holds its loads back by hand rather than racing them against the clock, so its result doesn't depend on timing, apart from the times in the crash row. Only lease-cache's results are tested: the rest are what each library did in this run, at the version shown.

For the rows with Valkey down, every client is set to reject a command while it is disconnected, rather than queue it until Valkey is back (and `@keyv/redis` to stop trying to connect after 200 ms). So those rows show what the library does with the error, not how long its client waits. Each library is set up with the option its documentation gives for the store failing, listed beside it below: lease-cache's `onUnavailable` (without it, a read rejects with Valkey's error), BentoCache's `suppressL2Errors: true` (on by default only with a memory tier in front), and `@keyv/redis`'s `throwOnErrors: false`, its default. cachified and its Redis adapter have no such option.

The crash row gives the time from the start of the crashed read to the start of the next read's load, as measured in this run. lease-cache's next read waits for the crashed read's lease to run out; a library without a lease loads at once, so its time is how long the crash and the next read took.

## What the report doesn't show

lease-cache covers one part of caching, and does less than the others:

- It has no memory tier, no stale-while-revalidate on expiry, and no tags. To get them, put it under a fuller cache, as the [read-through cache demo](/demos/read-through-cache/) does with BentoCache.
- It only stores in Valkey or Redis.
- A miss runs two scripts, and a reader waiting on another's load runs one more every `pollMs`, where the others send plain commands. The command rows count each command a script runs.
- A reader on another instance sees a value up to `pollMs` after it is cached, since it polls rather than subscribing.
- After the instance loading a key crashes, the next read waits until the lease runs out (`leaseMs`).

To run the comparison yourself, from a checkout of the repository in its devcontainer, which runs Valkey at `valkey:6379`:

```sh
nx run @leyman/e2e-lease-cache-comparison:comparison-report
```

It writes `e2e/lease-cache-comparison/report/lease-cache.json`. The comparison can't run in the browser, since it needs Valkey.

<LeaseCacheComparison />
