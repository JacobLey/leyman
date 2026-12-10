---
description: The constant-consistent-hash specification in brief, what every implementation must compute exactly, how the specification is versioned, and the test vectors every implementation is checked against.
---

# Specification

Every implementation of constant-consistent-hash follows one [specification](https://github.com/JacobLey/leyman/blob/main/tools/constant-consistent-hash/ts/SPEC.md), which describes `consistentHash(key, range, { seed })` step by step, precisely enough for any language to return the same buckets as the TypeScript package. Because of it, a Go service and a TypeScript one can agree on which shard holds a key without sharing any code. This page summarizes it, and the specification itself is the reference for writing an implementation.

## Inputs

| Input   | Description                                                                                                               |
| ------- | ------------------------------------------------------------------------------------------------------------------------- |
| `key`   | A Unicode string, hashed as its UTF-8 bytes. A lone surrogate, which only a UTF-16 string can hold, is encoded as U+FFFD. |
| `range` | An integer from 1 to 2^48.                                                                                                |
| `seed`  | An unsigned 32-bit integer, `0` by default.                                                                               |

An implementation should reject a `range` or `seed` out of bounds.

## What an implementation computes

The key's bytes are hashed in one pass into two 32-bit words, with two multiply and xor lanes as in [cyrb53](https://github.com/bryc/code/blob/master/jshash/experimental/cyrb53.js). Those two words are what `hashKey` returns. The 48 bits that pick a block of buckets come straight from them, and every other random value a lookup needs comes from the [lowbias32](https://github.com/skeeto/hash-prospector) integer hash of them, indexed by the block and what the value is for.

The lookup then finds the key's bucket for the next power of 2 at or above `range`. If that bucket is past `range`, it decides whether the top block holds a second bucket for the key below `range`, and otherwise falls back to the key's bucket for the power of 2 below. [Why constant-consistent-hash](/packages/constant-consistent-hash/why#how-it-works) explains each step and why the result is balanced.

The specification only uses operations every language has the same way:

- 32-bit unsigned integer arithmetic that wraps, multiplication keeping the low 32 bits, logical right shifts, and bitwise xor, and and or.
- IEEE-754 doubles in exactly two steps, evaluated in the order written. No expression has the shape `a × b + c`, so a compiler that fuses multiply and add doesn't change the result, but "fast math" reordering would.
- Integers up to 2^53, for buckets and ranges, which a double or a 64-bit integer holds exactly.

The specification also points out where languages differ. Shifting a 32-bit integer by 32 does nothing in JavaScript and gives 0 in Go, so the step that would need it is split into cases.

## Versions

The specification is at version 1.0. Its version is `major.minor`, independent of the packages' versions:

- A major version changes a hash or a bucket, so implementations on different majors place keys differently.
- A minor version adds something an older implementation can ignore.
- A wording fix changes neither.

Each implementation exports the version it implements: `SPEC_VERSION` in TypeScript and Rust, and `SpecVersion` in Go.

## Test vectors

The [test vectors](https://github.com/JacobLey/leyman/tree/main/tools/constant-consistent-hash/test-vectors) list `hashKey` and `consistentHash` for keys of every UTF-8 encoded length, seeds up to the largest, and ranges up to 2^48. Every implementation in the repository depends on them through its own package manager, and asserts it returns exactly those values, so each is held to the specification rather than to the others.

```json
{
  "specVersion": "1.0",
  "ranges": [1, 2, 7],
  "vectors": [
    {
      "description": "UUID",
      "key": "00000000-0000-4000-8000-000000000000",
      "seed": 0,
      "hash": [865118427, 3574204183],
      "buckets": [0, 1, 2]
    }
  ]
}
```

`hash` is `hashKey(key, { seed })`, and `buckets[i]` is `consistentHash(key, ranges[i], { seed })`. Ranges go past 2^32, so read them and the buckets as 64-bit integers or doubles.

The npm package ships the specification as `SPEC.md` and a copy of the vectors as `out/test-vectors.json`, so a port can be checked from the package alone. A complete implementation should also pass the property the TypeScript tests check: for many keys, growing `range` by one never moves a key anywhere but the new bucket.
