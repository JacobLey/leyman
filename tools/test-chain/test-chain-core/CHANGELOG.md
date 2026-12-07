# test-chain-core

## 0.2.4

### Patch Changes

- b1e5875: A hook or test chained from a hook that failed no longer runs. Before, an `after`/`afterEach` hook chained from a failed hook ran with the context from before the failure, missing what its types said it receives, and one chained from a hook the framework skipped after the failure (such as a later `before` in the same suite) failed with a misleading `HookOrderError`. Now neither runs, nor does anything chained from them, and the framework reports only the original failure. Hooks that aren't chained from the failed hook still run as the framework runs them, such as the suite's `after` hooks after a failed `before`, so chain a cleanup from the hook that creates what it cleans up. A skipped `done`-style callback has `done` called for it.
- 9da8f01: Give hooks and tests chained from a `before` or `after` hook the context of its latest run when the framework runs the same suites again in one process, as Mocha does when `run()` is called again (StrykerJS runs every mutant that way). They used to get the first run's context, so an `after` hook cleaned up only what the first run made, and an `after` hook chained from a nested suite's `after` hook failed with a `HookOrderError` from the second run on.
- 320dab9: A hook that returns a `Promise` of a number, string, boolean, bigint or symbol is a type error, as the same value without the promise already was. It used to compile and then fail with `HookContextError` when the hook ran, as in `beforeEach(() => db.insert(user))` where `insert` resolves to a boolean.
- 600217a: The README and `CheckedAdditionalContext`'s documentation say that a `Promise` of a number, string or boolean passes the types and is only rejected at runtime, and the README says that entrypoint callbacks receive only the framework's arguments.

## 0.2.3

### Patch Changes

- 4de8746: - A hook or test chained from a hook that isn't in scope fails with `HookOrderError`, instead of waiting forever or receiving the wrong context. The message names the hook, and its `cause` shows where the hook is declared.
  - In scope means the suite that declares the hook and suites nested in it, plus, for an `after` hook, an `after` hook of a nested suite.

## 0.2.2

### Patch Changes

- 9c82c6d: Rewrite the README (and WHY file, where there is one) to introduce the problem before the package, in plainer prose.

## 0.2.1

### Patch Changes

- a66d307: Require Node.js 22.12.0 or later (`engines.node` was `>=22`). 22.12.0 is the oldest Node.js where the test runner starts, since mocha needs `require()` of ES modules, so it is the oldest version the package is tested on. Nothing changed for Node.js 22.12 and later.

## 0.2.0

### Minor Changes

- 8461cca: Supports Node.js 22: `engines.node` is now `>=22`, down from `>=24`. The package uses no API newer than Node.js 22 has, and is built and tested against it.

## 0.1.3

### Patch Changes

- bc61063: Hooks must return a plain object, a `Promise` of one, or nothing. Returning an array, function, `Map`, `Set`, `Date` or `RegExp` is now a type error, and a hook that returns a class instance (or any other object whose prototype isn't `Object.prototype` or `null`) fails with `HookContextError`, rather than leaving the instance's methods typed on the context but missing from it. `test-chain-core` exports `HookContextError` and `CheckedAdditionalContext`.
- a924b13: Document in the README what `createChain` returns, the `ChainNames` fields, `HookOrderError` and the exported types.

## 0.1.2

### Patch Changes

- c7757b7: When a hook runs before the hook it is chained from, hooks chained after it now also fail with `HookOrderError`, instead of waiting for its context until the framework times out.

## 0.1.1

### Patch Changes

- 15f5262: Fix README links that were broken on npm: relative links (such as WHY files and sibling packages) are now absolute, table-of-contents anchors match their headings, LICENSE badges point at the right path, and `repository` now names the package's directory in the monorepo.

## 0.1.0

### Minor Changes

- a7a4187: Export `EmptyContext`, the context before any hook has added to it, and use it as the initial context of every chain
