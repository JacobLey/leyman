---
description: Stateless consistent hashing in constant time with no loops, which only moves keys into a newly added bucket. Specified so any language can return the same buckets.
---

# constant-consistent-hash

<ProjectHeader />

Spreading keys across buckets (database shards, cache nodes, workers) with `hash(key) % n` balances well, but adding a bucket moves almost every key, and each move is data to copy or a cache to warm again. A consistent hash keeps the buckets balanced while moving as few keys as possible.

Ideally, going from `n` to `n + 1` buckets moves only the `1/(n + 1)` of keys the new bucket needs, and moves all of them into that new bucket. Jump hash does this without any stored state, but it loops once for each time a key moves as the count grows, so a lookup takes O(log n). Power consistent hashing and JumpBackHash are constant time on average, but still loop a number of times that depends on the key.

constant-consistent-hash does the same with a fixed amount of work per lookup, and no loops, for up to 2^48 buckets. A lookup only needs the key and the bucket count, so there is no ring or table to build or keep in sync:

```ts
import { consistentHash } from 'constant-consistent-hash';

const shard = consistentHash('00000000-0000-4000-8000-000000000000', 7);
// 2

// With an 8th shard, the key either stays in shard 2 or moves to shard 7
consistentHash('00000000-0000-4000-8000-000000000000', 8);
```

**[Get started →](/packages/constant-consistent-hash/getting-started)**

## Features

- Every bucket gets an equal share of keys, without virtual nodes or any tuning.
- Adding a bucket only moves keys into it, and removing the last bucket only moves the keys that were in it.
- A lookup is at most two calls to the same constant-time step, plus two random values, with no loop over buckets or jumps.
- A `seed` selects an independent hash function, so hashing the same keys at two layers (shard, then node within the shard) doesn't correlate them.
- The algorithm is [specified](/packages/constant-consistent-hash/reference/specification) over UTF-8 bytes and 32-bit integer operations, with test vectors, so any language can return exactly the same buckets. Go and Rust implementations in the repository are tested against the same vectors.
- It has no dependencies, and runs in Node.js 22.12 or later and in browsers.

## Limits

Buckets are numbered `0` to `n - 1`, and can only be added and removed at the end. To take a bucket out of the middle, keep the count and map that bucket's number to a replacement in your own code. Every bucket gets the same share, so a larger node needs several bucket numbers.

The key hash is fast rather than cryptographic. It spreads keys you generate, such as UUIDs, evenly, but someone who can choose keys can put them all in one bucket, and the `seed` doesn't stop that.

When nodes come and go anywhere in the list, or have different sizes, [weighted-rendezvous-hash](/packages/weighted-rendezvous-hash/), built on this package's key hash, takes time in proportion to the number of nodes instead.

## Compared to

|                                 | constant-consistent-hash | Modulo (`hash % n`) | Hash ring                 | Rendezvous (HRW) | Jump hash | Power CH / JumpBackHash |
| ------------------------------- | ------------------------ | ------------------- | ------------------------- | ---------------- | --------- | ----------------------- |
| Time per lookup                 | O(1), no loops           | O(1)                | O(log n)                  | O(n)             | O(log n)  | O(1) on average         |
| Keys moved when adding a bucket | 1/(n + 1)                | almost all          | ~1/(n + 1), with variance | 1/(n + 1)        | 1/(n + 1) | 1/(n + 1)               |
| Memory                          | none                     | none                | ring of virtual nodes     | list of nodes    | none      | none                    |
| Remove any bucket               | ❌                       | ❌                  | ✅                        | ✅               | ❌        | ❌                      |

Jump hash, Power consistent hashing and JumpBackHash place keys in different buckets than this package, so one can't replace another on data that is already placed. [Why constant-consistent-hash](/packages/constant-consistent-hash/why) explains how the algorithm avoids the loop, proves it balanced, and compares it with Maglev, AnchorHash and MementoHash too.

## Related

<ProjectRelated />
