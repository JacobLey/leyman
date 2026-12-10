---
description: The Go and Rust implementations of constant-consistent-hash, the Rust one called from TypeScript through WASM, and why none of them is published.
---

# Other languages

Only the TypeScript package is published. The repository also has a Go and a Rust implementation, and the Rust one compiled to WASM for TypeScript. Each was written from the [specification](/packages/constant-consistent-hash/reference/specification) rather than translated from the TypeScript source, and each returns exactly the buckets of the shared test vectors. They exist to check that the specification is complete and unambiguous, since a second implementation in JavaScript would likely repeat the first one's mistakes, while Go and Rust handle integers differently.

To use one, copy it from the repository, or implement the specification in your own language and check it against the test vectors that ship in the npm package.

## Go

The [Go implementation](https://github.com/JacobLey/leyman/tree/main/tools/constant-consistent-hash/go) has one function:

```go
import consistenthash "github.com/JacobLey/leyman/tools/constant-consistent-hash/go"

bucket, err := consistenthash.Bucket("00000000-0000-4000-8000-000000000000", 7, 0)
// 2
```

`Bucket(key, buckets, seed)` returns a bucket from `0` to `buckets - 1`, or `ErrBuckets` when `buckets` isn't from 1 to 2^48. The key is hashed as its bytes, so give it as UTF-8 to match the other languages. It implements version 1.0 of the specification, exported as `SpecVersion`.

It isn't published as a Go module.

## Rust

The [Rust implementation](https://github.com/JacobLey/leyman/tree/main/tools/constant-consistent-hash/rust) has no dependencies:

```rust
use constant_consistent_hash_rust::bucket;

let shard = bucket("00000000-0000-4000-8000-000000000000", 7, 0)?;
// 2
```

`bucket(key, buckets, seed)` returns a bucket from `0` to `buckets - 1`, or `BucketsOutOfBounds` when `buckets` isn't from 1 to 2^48. `hash_key(key, seed)` returns the two 32-bit words a key hashes to. It implements version 1.0 of the specification, exported as `SPEC_VERSION`.

It isn't published as a crate. It also keeps the Rust toolchain, the WASM build and their CI working in the repository, for Rust code called from TypeScript.

## From TypeScript through WASM

[`@leyman/constant-consistent-hash-wasm`](https://github.com/JacobLey/leyman/tree/main/tools/constant-consistent-hash/wasm) calls the Rust implementation from TypeScript, compiled to WASM, on Node.js and in browsers. Its `consistentHash` and `hashKey` have the same signatures, results and errors as the TypeScript package's, which its tests check: every test vector, lone surrogates, and the bounds of `range` and `seed`.

It isn't published either, and the TypeScript package is the one to use. A key has to be copied to cross into WASM, so it is slower, and the `.wasm` adds about 9 KB gzipped. Measured on Node.js 24 on one arm64 machine, with a 36 character key:

|                  | TypeScript | WASM   |
| ---------------- | ---------- | ------ |
| `hashKey`        | 61 ns      | 246 ns |
| `consistentHash` | 73 ns      | 170 ns |

In a browser, the package's `browser` entry point fetches the `.wasm` with a top-level `await`, which Vite bundles with no configuration. The [`e2e-constant-consistent-hash-wasm-browser`](https://github.com/JacobLey/leyman/tree/main/e2e/constant-consistent-hash-wasm-browser) tests build an app with it and run every test vector in Chromium, Firefox and WebKit.
