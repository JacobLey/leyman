---
# @manual-start frontmatter
description: The stampede and invalidation race in read-through caches, how leases solve both, why one token check is enough, and how lease-cache compares.
# @manual-end frontmatter
---

<!-- @generated-signature v1:00d604c06bf0e28a65f030955aa31e95 Generated from tools/lease-cache/WHY-LEASE-CACHE.md by docs/scripts/populate-docs.mjs (nx run @leyman/docs:populate-docs). Edit tools/lease-cache/WHY-LEASE-CACHE.md instead, and the description only here. -->

# Why lease-cache?

## The problem

A read-through cache returns the cached value, or loads it on a miss and caches it. Two things go wrong once several instances (processes, pods) share the cache.

When a popular key expires, every instance misses it at once, and each sends the same query to the database (a "stampede"). Most libraries merge concurrent misses _within_ an instance, so 100 requests in one process become one load, but with 20 instances the database still sees 20.

A slow load can also cache outdated data. The usual way to keep a cache current is to invalidate a key after changing its data, but a load already in progress can undo that:

```
reader                        writer
──────                        ──────
miss, start loading
  read the row (old)
                              update the row
                              invalidate the key
  cache what was read (old)
```

The invalidation happened, but the old row is now cached, and served until it expires. The reader read before the update, and the writer invalidated after it. The race is between the reader's read and its write to the cache, where an invalidation has nothing to delete yet.

Both problems are well known. [memcache at Facebook](https://www.usenix.org/system/files/conference/nsdi13/nsdi13-final170_update.pdf) (Nishtala et al., NSDI 2013, section 3.2.1) solves both with one mechanism, **leases**, and this package implements them on Valkey (or Redis).

## How it works

Each key has a value and a lease, stored next to each other. A lease is a random token, with an expiry.

1. **Read or lease.** A reader that finds the value returns it. On a miss, it takes the lease with its own token (`SET lease token NX PX leaseMs`), unless another reader holds it.
2. **Load and fill.** The lease holder loads the value, then caches it _only if the lease still holds its token_, and frees the lease in the same step.
3. **Wait.** A reader that finds the lease taken checks again every `pollMs`, and returns the value once the holder caches it.
4. **Invalidate** deletes the value and the lease together.

With `staleMs`, step 4 first copies the value to a stale key that lives for `staleMs`, and a reader in step 3 returns it instead of waiting. The lease holder still loads, and its fill deletes the stale value. This is memcache's "stale values" (section 3.2.1 again). For reads that can live with data from just before the change, an invalidation then costs no waiting.

Each step is one Lua script, which Valkey runs atomically, so no other command can run between its check and its write.

This stops the stampede because only the lease holder loads, and every other instance waits for its value. Step 2's check stops the race, as the next section shows.

## Why it is correct

**Claim:** once `invalidate(key)` returns, no load that started before it can cache a value for `key`.

1. A value is only cached by a fill, and a fill only succeeds if the lease holds the filler's token at that moment.
2. `invalidate` deletes the lease. Tokens are random and never reused, so once the lease is deleted, no existing token can match it again. Any later lease holds a new token.
3. So a fill that succeeds after an invalidation belongs to a lease taken after the invalidation, and its reader took the lease before it started loading.
4. That load therefore started after the invalidation, and so after the change it was invalidated for. It reads the new data.

The fill that loses its lease still returns what it loaded to its own caller. That value was current when the read began, which is the most a read without a lock can guarantee.

**What it relies on:**

- **Invalidate after the change is committed.** Invalidating first leaves a window where a new load reads the old data and caches it, as with any cache.
- **Loads read committed, current data.** A load that reads from a lagging replica can still read the old row after the invalidation. memcache handles this with "remote markers" between regions. This package doesn't, so load from the primary (or accept staleness up to the replica's lag).
- **Valkey keeps what it acknowledged.** Valkey copies writes to its replicas after answering. If a primary fails before an invalidation reached the replica that takes over, the old value is back, or the lease of a load that read the old row, which can then cache it. It is served until `ttlMs` at most. The same goes for a server that restarts from an older snapshot.
- **A cache in front keeps only what this one cached.** A memory tier that keeps every value `get` returns would keep the very load an invalidation stopped from caching. `read()` says whether, and for how long, Valkey caches each value, so the tier in front can keep it no longer (and not at all when it isn't cached).
- **Every change invalidates.** A change that never calls `invalidate` stays cached until `ttlMs`, as with any cache.

**What is safe without extra care:**

- **A load that outlives its lease.** Another reader may take the lease and load too. That costs a duplicate load but can't cache a wrong value, since the first reader's fill then fails its check. Set `leaseMs` above the usual load time to keep it rare. `onLeaseExpired` tells when it happens.
- **Clocks.** Lease and value expiry are measured by Valkey, so the clients' clocks don't affect correctness.
- **A reader that stops waiting** (`waitMs`) loads without a lease, and so never caches. Its value is current when its read began.
- **Stale values** (`staleMs`) are only returned to readers that would otherwise wait, and aren't cached as the value, so the claim above still holds. Each fill deletes the stale value, so a reader is never handed one older than a value cached since.
- **A crashed holder** leaves a lease that runs out after `leaseMs`, then a waiting reader takes over.
- **Valkey going down.** Reads reject, or with `onUnavailable` load without caching, which caches nothing it could later serve wrong. `invalidate()` always rejects, so a writer knows when an invalidation didn't happen.

## Design decisions

- **Lua scripts.** Each step needs a check and a write with nothing in between, which a script gives in one round trip. The only command needed is `EVAL`, so any Valkey or Redis client works (`LeaseCacheConnection` is that one method). It has ioredis's signature, so ioredis and iovalkey fit as they are, and other clients need a few lines, each tested. A client that runs scripts by hash, like Valkey GLIDE, keeps doing so behind its adapter, which is why the interface has no `EVALSHA` of its own.
- **Hash tags.** The value, lease and stale value keys share a `{key}` tag, so a cluster places them on the same node, which a script touching several requires. A key that is empty or starts with `}` would have an empty tag, and a prefix with `{` would change the tag, so both are rejected.
- **Polling.** A waiting reader checks again every `pollMs` instead of subscribing to a channel. Pub/sub would answer faster, but needs a subscriber connection per process and handling for messages missed while subscribing. Waits are short (one load), so a few cheap `GET`s are simpler. Readers of one key in one process share them, so their number grows with the number of processes rather than readers.
- **Sharing inside a process, only with what started later.** A reader only joins a check that is yet to be sent, or a load without a lease that started after the reader did. Joining an earlier one would be cheaper still, but could return a value from before an invalidation that had finished when the read began. A test runs the real scripts in every order that two readers, a write and a lost reply can take, and random orders of more, and checks that no read returns such a value.
- **`invalidate` frees the lease too.** The next reader takes a new lease and loads right away, rather than waiting on a load already known to be outdated.
- **Stale values only after an invalidation, and opt-in.** A value that expires on its own has no stale copy, because `ttlMs` is the longest a value may be served, and stale-while-revalidate on expiry belongs to the cache in front (e.g. BentoCache's grace periods). An invalidation is different, since the data is known to have changed, and only the caller knows whether the old value is still useful for a moment.
- **JSON values.** One format every client can read, and `null` caches like any value, so a missing row isn't looked up again on every read.

## Compared to alternatives

The [comparison page](/packages/lease-cache/comparison) shows the report from last night's run. It runs lease-cache, [BentoCache](https://bentocache.dev), [cache-manager](https://github.com/jaredwray/cacheable) (with `@keyv/redis`) and [cachified](https://github.com/epicweb-dev/cachified) (with `cachified-redis-adapter`) through the same scenarios on Valkey: how many times a key is loaded when every instance misses it at once, what the next read returns after an invalidation lands mid-load, what the next read does after the loading instance crashes, what reads and invalidations do while Valkey is down, and how many commands Valkey runs for a miss and a hit. The results are there rather than here, so they stay current.

What the report doesn't cover, as of BentoCache 1.6.1, cache-manager 7.2.9 and cachified 5.7.2:

|                                       | lease-cache                       | BentoCache                                 | cache-manager                      | cachified              |
| ------------------------------------- | --------------------------------- | ------------------------------------------ | ---------------------------------- | ---------------------- |
| Stale values while the next load runs | after an invalidation (`staleMs`) | grace periods                              | before expiry (`refreshThreshold`) | `staleWhileRevalidate` |
| Memory tier                           | ❌                                | ✅, kept in sync across instances by a bus | several stores, read in order      | one store per call     |
| Tags                                  | ❌                                | ✅                                         | ❌                                 | ❌                     |
| Stores                                | Valkey, Redis                     | many                                       | many (Keyv)                        | many (adapters)        |

BentoCache's maintainer considered distributed locks and decided against them for now ([Julien-R44/bentocache#2](https://github.com/Julien-R44/bentocache/issues/2)). A distributed lock (e.g. Redlock) around the loader stops the stampede, but it doesn't help with the race. The lock only decides who loads, and has no say in whether the result may still be cached when the load finishes.

lease-cache covers one part of a cache, and works alongside a fuller cache rather than replacing one. The [read-through cache demo](/demos/read-through-cache/) makes it the shared tier under BentoCache's memory tier and stale-while-revalidate.

## Non-goals

- **A full cache.** No in-memory tier, tags, or storage other than Valkey/Redis.
- **Mutual exclusion.** A lease that runs out lets a second load start. It saves load, and protects what is cached, but it is no lock for side effects that must never run twice.
- **Consistency across regions** or with lagging replicas (see [what it relies on](#why-it-is-correct)).
