# e2e-lease-cache-comparison

Runs lease-cache and the top read-through caches it is compared to through the same scenarios on Valkey, for the report on the docs site.

The libraries are [BentoCache](https://bentocache.dev), [cache-manager](https://github.com/jaredwray/cacheable) with a Keyv Redis store, and [cachified](https://github.com/epicweb-dev/cachified) with `cachified-redis-adapter`. Each is set up as its documentation shows, with Valkey as its only store: that is the tier lease-cache covers, and a memory tier in front would only add another copy of what is in Valkey. Each instance (a process, a pod) is its own connection and its own cache object, so whatever a library merges or keeps in memory stays within one instance, as it would across processes. The adapters are in [`src/libraries.ts`](./src/libraries.ts).

Each scenario in [`src/scenarios.ts`](./src/scenarios.ts) controls its loads by hand, so its result doesn't depend on timing:

- **Stampede:** 5 instances each read the same missing key 4 times at once. The load is held back until every instance has started a load or is waiting on one, and the report counts the loads.
- **Invalidation mid-load:** one instance reads the row and is still loading when another changes the row and invalidates the key. The report shows what the next read returns.
- **Crashed loader:** the instance loading a key crashes. The report shows whether the next read waits for lease-cache's lease to run out (`leaseMs` is 500 here), and whether it caches what it loads.
- **Valkey down:** an instance whose Valkey refuses every connection reads a key, then invalidates it. Each client is set to reject a command while disconnected rather than queue it, so this shows what the library does with the error. A promise that hasn't settled after 2 seconds is reported as stalled.
- **Commands:** what Valkey runs for one miss and one hit, from `CLIENT LIST`'s `tot-cmds`, which counts a script and each command inside it.

A nightly workflow runs `nx run @leyman/e2e-lease-cache-comparison:comparison-report`, which writes `report/lease-cache.json`. It never gates anything: it isn't part of `verify`, and doesn't run on pull requests or pushes. It needs Valkey at `valkey:6379`, as in the devcontainer, and uses database 7, with each run's keys under a prefix of their own.

Tests only assert lease-cache's own results. Another library's results are what the report shows: one behaving differently, failing or stalling is a result, and doesn't fail anything.

Add a library in [`src/libraries.ts`](./src/libraries.ts), and a scenario in [`src/scenarios.ts`](./src/scenarios.ts), with its rows in [`src/report.ts`](./src/report.ts).

What the report doesn't cover (a memory tier, stale-while-revalidate, tags, other stores) is written by hand in [lease-cache's WHY file](../../tools/lease-cache/WHY-LEASE-CACHE.md#compared-to-alternatives), with the versions inspected. Re-check it now and then, and bump the versions.

It is not published.
