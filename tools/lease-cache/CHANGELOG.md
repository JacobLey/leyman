# lease-cache

## 0.4.6

### Patch Changes

- 0cbd95b: README and WHY: link to the new [comparison page](https://jacobley.github.io/leyman/packages/lease-cache/comparison), which runs lease-cache, BentoCache, cache-manager and cachified through the same scenarios on Valkey every night, in place of the hand-written comparison from October 2026. What the report doesn't cover stays in the WHY file, with the versions inspected.
- 47f0530: Document in the README that `undefined` is the only loaded value checked at runtime, so a `Date` in a value typed `any` is cached as a string while the read that loaded it returns the `Date`.

## 0.4.5

### Patch Changes

- 444ec41: The README states the supported Node.js version (22.12 or later).
- f5a6e55: Type-check the README's examples against the package's types.
- 46bec35: `package.json` `types` names the declaration file (`.d.ts`), rather than the JavaScript file beside it. TypeScript resolved both to the same declarations, so nothing changes for consumers.

## 0.4.4

### Patch Changes

- 4de8746: - A `LeaseCacheDurationError`'s message says what a duration must be, e.g. `Invalid pollMs: NaN. It must be a finite number above 0.`

## 0.4.3

### Patch Changes

- 754dbcc: Bring the WHY file in line with its docs site page, which is now generated from it, and drop its centered header, contents list and horizontal rules.

## 0.4.2

### Patch Changes

- 9e82d20: Rewrite the README (and WHY file, where there is one) to introduce the problem before the package, in plainer prose.
- 1e6aa0a: Rewrite the README introduction to explain the problem before the package, and simplify the description.

## 0.4.1

### Patch Changes

- a66d307: Require Node.js 22.12.0 or later (`engines.node` was `>=22`). 22.12.0 is the oldest Node.js where the test runner starts, since mocha needs `require()` of ES modules, so it is the oldest version the package is tested on. Nothing changed for Node.js 22.12 and later.

## 0.4.0

### Minor Changes

- 8461cca: Supports Node.js 22: `engines.node` is now `>=22`, down from `>=24`. The package uses no API newer than Node.js 22 has, and is built and tested against it.

## 0.3.1

### Patch Changes

- 7e4c3b2: `homepage` points at the package's docs site page, which the README links too.
- 9a353c5: `get` and `read` accept values typed with interfaces. Loaded values are checked with the new `JsonValue<T>` type, which still rejects a `Date`, a function or `undefined`.
- 321d0cc: Say in the README and on `Json` that loaded values must be type aliases rather than interfaces, and list what each `read()` source means in the README.

## 0.3.0

### Minor Changes

- c89d8c9: Keys and prefixes that break on a cluster are rejected. A key that is empty or starts with `}` has an empty hash tag, so a cluster would put its value, lease and stale value on different nodes, and every script on it would fail with `CROSSSLOT`. `get`, `read` and `invalidate` now reject it with `LeaseCacheKeyError`. A prefix containing `{` would change the tag of every key, so the constructor throws `LeaseCachePrefixError`.

### Patch Changes

- 496d862: With `onUnavailable`, only Valkey's own errors count as Valkey failing. An error thrown by a `ttlMs` function or by `onWait` used to be reported to `onUnavailable` as if Valkey were down, and the read returned the value without caching it (`source: 'unavailable'`). The read now rejects with that error, as it does without `onUnavailable`.

## 0.2.0

### Minor Changes

- 21cda78: `get(key, load, { ttlMs })` caches one value for its own time, or for a time computed from the value.
- 07ddc29: `read(key, load, options)` returns `{ value, source, ttlMs }`: where the value came from, and how much longer Valkey caches it (`0` when it doesn't), so a memory tier in front keeps a value no longer than lease-cache does, and never keeps one it didn't cache. Errors now extend `LeaseCacheError`.
- fdef14e: With `staleMs`, `invalidate(key)` keeps the old value as stale for that long, and readers that would wait on the next load return it right away. The lease holder still loads, and its fill deletes the stale value, so a stale value is never older than one cached since.
- a66f0fd: `onUnavailable(error, key)` keeps reads working while Valkey is down: a read that hits a Valkey error reports it, and loads the value without caching it (`source: 'unavailable'`). Without it, reads reject as before. `invalidate()` always rejects when Valkey fails. A failed load now rejects with the loader's error even when freeing its lease fails too.

### Patch Changes

- 07ddc29: Durations are rounded up to whole milliseconds, and invalid ones throw `LeaseCacheDurationError`, rather than failing in Valkey after the value was loaded, with the lease left held. A loader that returns `undefined` rejects with `LeaseCacheValueError` rather than caching a value every later read failed to parse. `onWait` is called once per wait, not on every check.

## 0.1.0

### Minor Changes

- 43cbba4: Initial release: `new LeaseCache(options)` is a read-through cache on Valkey or Redis with memcache-style leases. `get(key, load)` loads a missing key once across every instance sharing the server: the first reader to miss takes a lease and loads, and the others wait for its value. `invalidate(key)` deletes the value and its lease together, so a load that started before it returns to its caller but never caches what it read. Works with any client that has `eval`, such as ioredis.
