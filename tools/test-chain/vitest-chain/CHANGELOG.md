# vitest-chain

## 0.3.0

### Minor Changes

- a6dd5c2: Supports Vitest 4, from 4.1.0.
- 02974c8: Hooks, tests and suites take Vitest's own options, in the same places: `beforeAll(startDb, 60_000)`, `test(name, { retry: 2 }, fn)`, `describe(name, { timeout }, fn)`. They were a type error, and ignored in JavaScript. A test without a callback is reported as still to be written, rather than failing its file.

### Patch Changes

- 61d7e64: A test or hook that times out, or a `done` test that throws after it returned, no longer breaks the files run after it in the same process. Hooks and tests can't be declared while another is executing, and one that never settled counted as executing for good, so every later file failed to load with `Cannot create new hook/suite/test while executing a hook/test`. That happened with Mocha's `--parallel` and with Vitest's `isolate: false`.
- 3daf932: A context key that a later hook returns again has the type that hook returned, as it has its value. It used to be the intersection of both types, so a test could read `user.admin` though the later hook returned a user without it, and a key returned with another type became `never`. A test that relied on that no longer compiles: it was reading something that isn't there.
- 611118b: The description on npm, and the first line of the README, say what the package does and what for.
- Updated dependencies [61d7e64]
- Updated dependencies [3daf932]
- Updated dependencies [02974c8]
  - test-chain-core@0.3.0

## 0.2.1

### Patch Changes

- b1e5875: A hook or test chained from a hook that failed no longer runs. Before, an `after`/`afterEach` hook chained from a failed hook ran with the context from before the failure, missing what its types said it receives, and one chained from a hook the framework skipped after the failure (such as a later `before` in the same suite) failed with a misleading `HookOrderError`. Now neither runs, nor does anything chained from them, and the framework reports only the original failure. Hooks that aren't chained from the failed hook still run as the framework runs them, such as the suite's `after` hooks after a failed `before`, so chain a cleanup from the hook that creates what it cleans up. A skipped `done`-style callback has `done` called for it.
- 320dab9: A hook that returns a `Promise` of a number, string, boolean, bigint or symbol is a type error, as the same value without the promise already was. It used to compile and then fail with `HookContextError` when the hook ran, as in `beforeEach(() => db.insert(user))` where `insert` resolves to a boolean.
- 12b49e3: The README says that a hook returning a `Promise` of a number, string or boolean (such as `beforeEach(() => db.insert(user))`) compiles but fails with `HookContextError`, and that Vitest 5 or later is required.
- 7228b37: Type-check the README's examples against the package's types.
- Updated dependencies [b1e5875]
- Updated dependencies [9da8f01]
- Updated dependencies [320dab9]
- Updated dependencies [600217a]
  - test-chain-core@0.2.4

## 0.2.0

### Minor Changes

- 4de8746: - Export `HookOrderError` and `HookContextError`, which chained hooks and tests fail with, so they can be imported without depending on `test-chain-core`.

### Patch Changes

- 4de8746: - A hook or test chained from a handle used outside the suite that declares its hook (and suites nested in it) fails with `HookOrderError`, instead of getting the wrong context or timing out. A parent's `afterAll` may chain from a nested suite's `afterAll`.
  - Lower the `vitest` peer range to `^5.0.0`, the oldest Vitest 5 it is tested with.
  - Tests may return any value, as in Vitest, so `() => expect(x).toBe(1)` compiles.
- Updated dependencies [4de8746]
  - test-chain-core@0.2.3

## 0.1.1

### Patch Changes

- 9c82c6d: Rewrite the README (and WHY file, where there is one) to introduce the problem before the package, in plainer prose.
- Updated dependencies [9c82c6d]
  - test-chain-core@0.2.2

## 0.1.0

### Minor Changes

- 8461cca: Supports Node.js 22.12 and later: `engines.node` is now `>=22.12.0`, down from `>=24`, the oldest version its test runner peer dependency supports.

### Patch Changes

- Updated dependencies [8461cca]
  - test-chain-core@0.2.0

## 0.0.5

### Patch Changes

- 7e4c3b2: `homepage` points at the package's docs site page, which the README links too.
- bc61063: Hooks must return a plain object, a `Promise` of one, or nothing. Returning an array, function, `Map`, `Set`, `Date` or `RegExp` is now a type error, and a hook that returns a class instance (or any other object whose prototype isn't `Object.prototype` or `null`) fails with `HookContextError`, rather than leaving the instance's methods typed on the context but missing from it. `test-chain-core` exports `HookContextError` and `CheckedAdditionalContext`.
- 29ba864: `beforeEach` and `afterEach` callbacks are typed with the test context alone. They were typed with a second `suite` argument, copied from vitest's types, which vitest never passes.
- 4cddf61: Document in the README the peer dependency to install, what a hook may return (only an object's own properties are merged), and the vitest features that are not wrapped.
- Updated dependencies [bc61063]
- Updated dependencies [a924b13]
  - test-chain-core@0.1.3

## 0.0.4

### Patch Changes

- ca8df5f: Require `vitest` ^5.0.3 as a peer dependency, which fixes a code injection advisory in `@vitest/mocker`.

## 0.0.3

### Patch Changes

- 15f5262: Fix README links that were broken on npm: relative links (such as WHY files and sibling packages) are now absolute, table-of-contents anchors match their headings, LICENSE badges point at the right path, and `repository` now names the package's directory in the monorepo.
- Updated dependencies [15f5262]
  - test-chain-core@0.1.1

## 0.0.2

### Patch Changes

- a7a4187: Export `EmptyContext`, the context before any hook has added to it, and use it as the initial context of every chain
- Updated dependencies [a7a4187]
  - test-chain-core@0.1.0
