---
description: consistentHash, hashKey and SPEC_VERSION, their options and errors, and the ConsistentHashOptions and KeyHash types.
---

# API

## `consistentHash(key, range, options?)`

Maps a key to a bucket.

| Parameter      | Type     | Default | Description                                                           |
| -------------- | -------- | ------- | --------------------------------------------------------------------- |
| `key`          | `string` | —       | Value to hash, as its UTF-8 bytes.                                    |
| `range`        | `number` | —       | Number of buckets, an integer from 1 to 2^48.                         |
| `options.seed` | `number` | `0`     | Integer from 0 to 2^32 - 1 that selects an independent hash function. |

**Returns** `number`: a bucket from `0` to `range - 1`. Growing `range` by one either keeps a key's bucket or moves it to the new bucket, `range`.

**Throws** `RangeError` when `range` or `seed` isn't an integer within its bounds.

```ts
import { consistentHash } from 'constant-consistent-hash';

consistentHash('00000000-0000-4000-8000-000000000000', 100); // 72
consistentHash('00000000-0000-4000-8000-000000000000', 100, { seed: 1 });
```

## `hashKey(key, options?)`

Returns the hash `consistentHash` places a key with: two independent unsigned 32-bit integers, computed from the key's UTF-8 bytes. Build other hashing schemes on it, as [weighted-rendezvous-hash](https://www.npmjs.com/package/weighted-rendezvous-hash) does, and they return the same results in every language that implements the [specification](/packages/constant-consistent-hash/reference/specification).

| Parameter      | Type     | Default | Description                                                           |
| -------------- | -------- | ------- | --------------------------------------------------------------------- |
| `key`          | `string` | —       | Value to hash, as its UTF-8 bytes.                                    |
| `options.seed` | `number` | `0`     | Integer from 0 to 2^32 - 1 that selects an independent hash function. |

**Returns** [`KeyHash`](#keyhash).

**Throws** `RangeError` when `seed` isn't an integer within its bounds.

```ts
import { hashKey } from 'constant-consistent-hash';

const [a, b] = hashKey('00000000-0000-4000-8000-000000000000');
// 865118427, 3574204183
```

Like `consistentHash`, it is fast but not cryptographic.

## `SPEC_VERSION`

The version of the [specification](/packages/constant-consistent-hash/reference/specification) this package implements, as a `major.minor` string: `'1.0'`. Two implementations return the same hashes and buckets when they share a major version.

## Types

### `ConsistentHashOptions`

The `options` of `consistentHash` and `hashKey`: `{ readonly seed?: number }`.

### `KeyHash`

What `hashKey` returns: `readonly [lane0: number, lane1: number]`, each an unsigned 32-bit integer.

## Strings with lone surrogates

A JavaScript string can hold a lone surrogate, which has no UTF-8 encoding. It is hashed as U+FFFD, the replacement character, as `TextEncoder` encodes it, so `'\uD800'` and `'�'` get the same bucket. Languages whose strings are UTF-8 can't hold one.
