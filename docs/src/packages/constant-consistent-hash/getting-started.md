---
description: Install constant-consistent-hash, map keys to buckets, grow and shrink the bucket count, and give each layer of hashing its own seed.
---

# Getting started

## Install

::: code-group

```sh [npm]
npm i constant-consistent-hash
```

```sh [pnpm]
pnpm add constant-consistent-hash
```

```sh [yarn]
yarn add constant-consistent-hash
```

:::

::: tip
constant-consistent-hash is ESM only, has no dependencies, and runs in Node.js 22.12 or later and in browsers. From CommonJS, load it with `await import('constant-consistent-hash')`.
:::

## Map a key to a bucket

`consistentHash(key, range)` returns a bucket from `0` to `range - 1`. The key is hashed as UTF-8, and the same key and range always give the same bucket, in any process and in any language that implements the [specification](/packages/constant-consistent-hash/reference/specification).

```ts
import { consistentHash } from 'constant-consistent-hash';

const shards = ['db-0', 'db-1', 'db-2', 'db-3', 'db-4', 'db-5', 'db-6'];

const shardFor = (userId: string): string => shards[consistentHash(userId, shards.length)]!;

shardFor('00000000-0000-4000-8000-000000000000'); // 'db-2'
```

## Change the number of buckets

Add buckets at the end. Going from 7 to 8 shards, a key either keeps its shard or moves to the new shard `7`, and about one key in eight moves. So only the keys the new shard should hold have to be copied, and every other key stays where it is.

Removing the last bucket is the reverse: the keys that were in it spread over the others, and no other key moves.

To take a bucket out of the middle, such as a shard that failed, keep the range and send that bucket's keys somewhere else in your own code:

```ts
import { consistentHash } from 'constant-consistent-hash';

declare const key: string;
// ---cut---
const range = 8;
// Shard 3 was retired, and its keys went to shard 5
const replaced = new Map([[3, 5]]);

const bucket = consistentHash(key, range);
const shard = replaced.get(bucket) ?? bucket;
```

## Use a seed per layer

When the same keys are hashed at two layers, such as a shard and then a node within the shard, the same hash function correlates them: every key in shard 3 of 8 would also go to the same few nodes within it. Give each layer its own `seed`, an integer from 0 to 2^32 - 1, which selects an independent hash function:

```ts
import { consistentHash } from 'constant-consistent-hash';

declare const key: string;
// ---cut---
const shard = consistentHash(key, 8, { seed: 1 });
const node = consistentHash(key, 3, { seed: 2 });
```

Changing a seed moves almost every key, so keep it fixed for as long as the data it placed. It isn't a secret either, and doesn't stop someone who chooses keys from aiming them at one bucket.

## Next steps

- [API](/packages/constant-consistent-hash/reference/api): `consistentHash`, `hashKey`, `SPEC_VERSION` and the exported types.
- [Specification](/packages/constant-consistent-hash/reference/specification): what every implementation computes, how it is versioned, and the test vectors.
- [Other languages](/packages/constant-consistent-hash/guides/other-languages): the Go and Rust implementations, and the Rust one from TypeScript through WASM.
- [Why constant-consistent-hash](/packages/constant-consistent-hash/why): how the algorithm works and why it is balanced.
