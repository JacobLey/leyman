# constant-consistent-hash

## 0.3.5

### Patch Changes

- 9ca6153: Point the package's homepage at its new docs site pages, which have a getting started guide, the API and a summary of the specification, and link them from the README.

## 0.3.4

### Patch Changes

- 26dd879: The test vectors it ships for ports (`out/test-vectors.json`) also cover the smallest code point of each UTF-8 length and the first after the surrogates, and two ranges that are neither powers of 2 nor one past (3 × 2^31 and 2^47 + 2^46), where a key can land on its block's second bucket.
- db00425: The README states the Node.js version it requires (22.12 or later), and that the `ConsistentHashOptions` and `KeyHash` types are exported.
- 82f2e68: Type-check the README's examples against the package's types.
- 46bec35: `package.json` `types` names the declaration file (`.d.ts`), rather than the JavaScript file beside it. TypeScript resolved both to the same declarations, so nothing changes for consumers.

## 0.3.3

### Patch Changes

- 4de8746: - Ship the test vectors SPEC.md relies on as `out/test-vectors.json`, so a port of the specification can be checked from the package alone.

## 0.3.2

### Patch Changes

- 1f4d8ba: The WHY file's examples are type-checked on the docs site, and the contents list is gone.

## 0.3.1

### Patch Changes

- 4f7dc97: Type `ConsistentHashOptions.seed` as `readonly`, since it is only read, so a readonly options object is accepted where a mutable type was expected.

## 0.3.0

### Minor Changes

- 822e6e2: Export `SPEC_VERSION`, the version of the language-independent specification the package implements (`'1.0'`). The specification is now versioned as `major.minor`: implementations that share a major version share keys (idempotency-keys) or buckets (constant-consistent-hash).

## 0.2.3

### Patch Changes

- 9c82c6d: Rewrite the README (and WHY file, where there is one) to introduce the problem before the package, in plainer prose.

## 0.2.2

### Patch Changes

- a66d307: Require Node.js 22.12.0 or later (`engines.node` was `>=22`). 22.12.0 is the oldest Node.js where the test runner starts, since mocha needs `require()` of ES modules, so it is the oldest version the package is tested on. Nothing changed for Node.js 22.12 and later.

## 0.2.1

### Patch Changes

- 1bb6371: The package's repository directory is now `tools/constant-consistent-hash/ts`, beside the Go, Rust and WASM implementations and the shared test vectors, and the README's links to the specification and the other implementations follow it.

## 0.2.0

### Minor Changes

- 8461cca: Supports Node.js 22: `engines.node` is now `>=22`, down from `>=24`. The package uses no API newer than Node.js 22 has, and is built and tested against it.

## 0.1.0

### Minor Changes

- dc55aa9: Initial release: `consistentHash(key, range, options?)` maps keys to buckets in constant time with no loops, keeps buckets evenly balanced, and only moves keys to the new bucket when the range grows. Includes a `seed` option for independent hash functions, and a language-independent specification with test vectors.
