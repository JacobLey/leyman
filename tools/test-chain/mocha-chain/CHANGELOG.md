# mocha-chain

## 1.4.0

### Minor Changes

- b89fe8e: Supports Mocha 11, from 11.1.0.

### Patch Changes

- 61d7e64: A test or hook that times out, or a `done` test that throws after it returned, no longer breaks the files run after it in the same process. Hooks and tests can't be declared while another is executing, and one that never settled counted as executing for good, so every later file failed to load with `Cannot create new hook/suite/test while executing a hook/test`. That happened with Mocha's `--parallel` and with Vitest's `isolate: false`.
- 3daf932: A context key that a later hook returns again has the type that hook returned, as it has its value. It used to be the intersection of both types, so a test could read `user.admin` though the later hook returned a user without it, and a key returned with another type became `never`. A test that relied on that no longer compiles: it was reading something that isn't there.
- 02974c8: A hook passed as a named function is reported by that name, as in Mocha (`"before each" hook: insertUser`), and a test without a callback is reported as pending, rather than failing its file.
- 611118b: The description on npm, and the first line of the README, say what the package does and what for.
- Updated dependencies [61d7e64]
- Updated dependencies [3daf932]
- Updated dependencies [02974c8]
  - test-chain-core@0.3.0

## 1.3.1

### Patch Changes

- b1e5875: A hook or test chained from a hook that failed no longer runs. Before, an `after`/`afterEach` hook chained from a failed hook ran with the context from before the failure, missing what its types said it receives, and one chained from a hook the framework skipped after the failure (such as a later `before` in the same suite) failed with a misleading `HookOrderError`. Now neither runs, nor does anything chained from them, and the framework reports only the original failure. Hooks that aren't chained from the failed hook still run as the framework runs them, such as the suite's `after` hooks after a failed `before`, so chain a cleanup from the hook that creates what it cleans up. A skipped `done`-style callback has `done` called for it.
- 9da8f01: Give hooks and tests chained from a `before` or `after` hook the context of its latest run when the framework runs the same suites again in one process, as Mocha does when `run()` is called again (StrykerJS runs every mutant that way). They used to get the first run's context, so an `after` hook cleaned up only what the first run made, and an `after` hook chained from a nested suite's `after` hook failed with a `HookOrderError` from the second run on.
- 320dab9: A hook that returns a `Promise` of a number, string, boolean, bigint or symbol is a type error, as the same value without the promise already was. It used to compile and then fail with `HookContextError` when the hook ran, as in `beforeEach(() => db.insert(user))` where `insert` resolves to a boolean.
- 861dc84: The README and the shipped skill say that a hook returning a `Promise` of a number, string or boolean (such as `beforeEach(() => db.insert(user))`) compiles but fails with `HookContextError`, and that Mocha 12 or later is required. The skill no longer suggests typing `this` by hand.
- 5907e19: Type-check the README's examples against the package's types.
- Updated dependencies [b1e5875]
- Updated dependencies [9da8f01]
- Updated dependencies [320dab9]
- Updated dependencies [600217a]
  - test-chain-core@0.2.4

## 1.3.0

### Minor Changes

- 4de8746: - Export `HookOrderError` and `HookContextError`, which chained hooks and tests fail with, so they can be imported without depending on `test-chain-core`.

### Patch Changes

- 4de8746: - A hook or test chained from a handle used outside the suite that declares its hook (and suites nested in it) fails with `HookOrderError`, instead of getting the wrong context or timing out. A parent's `after` may chain from a nested suite's `after`.
  - Lower the `mocha` peer range to `^12.0.0`, the oldest Mocha 12 it is tested with.
  - Tests that don't declare `done` may return any value, as in Mocha, so `() => expect(x).to.equal(1)` compiles.
- Updated dependencies [4de8746]
  - test-chain-core@0.2.3

## 1.2.2

### Patch Changes

- 1f4d8ba: The WHY file's examples are type-checked on the docs site, and the contents list is gone.
- 754dbcc: Bring the WHY file in line with its docs site page, which is now generated from it, and drop its centered header, contents list and horizontal rules.

## 1.2.1

### Patch Changes

- 9c82c6d: Rewrite the README (and WHY file, where there is one) to introduce the problem before the package, in plainer prose.
- Updated dependencies [9c82c6d]
  - test-chain-core@0.2.2

## 1.2.0

### Minor Changes

- 5e50afa: Ships a skill for coding agents, `skills/mocha-chain/SKILL.md`: how hooks pass typed context, which hooks chain from which, and why a chained hook still runs for every test in its suite.

## 1.1.0

### Minor Changes

- 8461cca: Supports Node.js 22.12 and later: `engines.node` is now `>=22.12.0`, down from `>=24`, the oldest version its test runner peer dependency supports.

### Patch Changes

- Updated dependencies [8461cca]
  - test-chain-core@0.2.0

## 1.0.2

### Patch Changes

- 7e4c3b2: `homepage` points at the package's docs site page, which the README links too.
- bc61063: Hooks must return a plain object, a `Promise` of one, or nothing. Returning an array, function, `Map`, `Set`, `Date` or `RegExp` is now a type error, and a hook that returns a class instance (or any other object whose prototype isn't `Object.prototype` or `null`) fails with `HookContextError`, rather than leaving the instance's methods typed on the context but missing from it. `test-chain-core` exports `HookContextError` and `CheckedAdditionalContext`.
- 5b870da: Document in the README the peer dependencies to install, what a hook may return (only an object's own properties are merged), `done` callbacks, `HookOrderError` and `xdescribe`/`xit`.
- Updated dependencies [bc61063]
- Updated dependencies [a924b13]
  - test-chain-core@0.1.3

## 1.0.1

### Patch Changes

- 15f5262: Fix README links that were broken on npm: relative links (such as WHY files and sibling packages) are now absolute, table-of-contents anchors match their headings, LICENSE badges point at the right path, and `repository` now names the package's directory in the monorepo.
- ac478a2: Make the package easier to find and evaluate: a clearer npm description and keywords, and a README that opens with highlights and how it compares to alternatives.
- Updated dependencies [15f5262]
  - test-chain-core@0.1.1

## 1.0.0

### Major Changes

- eaae490: Increase node engine requirement

### Minor Changes

- 5b26124: Update peer dependencies: mocha@12, sinon@22, @types/sinon@22
- 6a6633f: Update dependencies: @swc/helpers@0.5.23, @types/sinon@21.0.1, ajv@8.20.0, fast-equals@6.0.4, globby@16.2.4, mocha@11.8.0, prettier@3.9.9, sinon@21.1.2, uint8array-extras@1.6.0, yargs@18.2.0

### Patch Changes

- a7a4187: Export `EmptyContext`, the context before any hook has added to it, and use it as the initial context of every chain
- 778a3c2: Move framework-agnostic internals to `test-chain-core` and remove `haywire` dependency.
  
  Chained hooks that execute out of order now fail with `HookOrderError` rather than hanging or receiving an empty context, and hooks chained from a failed hook receive the context produced before the failure.
- 2ae16b8: Update READMEs to be more agent friendly
- Updated dependencies [a7a4187]
  - test-chain-core@0.1.0

## 0.0.11

### Patch Changes

- 2dfcf0d: Refactor dependencies to not require pnpmfile
- 9694f33: Bump dependencies
- Updated dependencies [2dfcf0d]
- Updated dependencies [9694f33]
  - haywire@0.1.8

## 0.0.10

### Patch Changes

- 282a5b7: Bump license version
- 75d9ae4: Migrate to using per-package eslint CLI instead of Nx plugin
- Updated dependencies [282a5b7]
- Updated dependencies [75d9ae4]
  - haywire@0.1.7

## 0.0.9

### Patch Changes

- 18cfe17: Add dev dependency on pnpm-dedicated-lockfile
- efd163f: Remove local files from publishing
- 37b2ec5: Move from nx-tsc to swc + tsc CLI
- 36d1c12: Bump dependencies
- Updated dependencies [18cfe17]
- Updated dependencies [efd163f]
- Updated dependencies [37b2ec5]
- Updated dependencies [36d1c12]
  - haywire@0.1.6

## 0.0.8

### Patch Changes

- e718f38: Update dependencies
- Updated dependencies [e718f38]
  - haywire@0.1.5

## 0.0.7

### Patch Changes

- f04c4fe: Remove unused type dependencies
  - haywire@0.1.4

## 0.0.6

### Patch Changes

- 2267d42: Ignored parameters should start with \_
- 19d5289: Fix missing test assertions
- bcd9e61: Bump dependencies
- Updated dependencies [19d5289]
- Updated dependencies [784035c]
- Updated dependencies [bcd9e61]
- Updated dependencies [cbb9ef5]
- Updated dependencies [24d8e87]
- Updated dependencies [1387a8c]
- Updated dependencies [c4af482]
  - haywire@0.1.4

## 0.0.5

### Patch Changes

- 3b3f77f: Bump dependencies
- 3285cb6: Bump biome version
- 9b58c82: Bump typescript version
- Updated dependencies [3b3f77f]
- Updated dependencies [3285cb6]
- Updated dependencies [7d6f471]
- Updated dependencies [9b58c82]
- Updated dependencies [231acc9]
- Updated dependencies [ff72123]
  - haywire@0.1.3

## 0.0.4

### Patch Changes

- 1de1659: Omit CHANGELOG from publish
- 725510a: Include npmignore ignore file
- Updated dependencies [1de1659]
- Updated dependencies [725510a]
  - haywire@0.1.2

## 0.0.3

### Patch Changes

- Updated dependencies
  - haywire@0.1.1

## 0.0.2

### Patch Changes

- 31f81fa: Internal dependency updates
- 3e7ee18: Dependency bumps
- f6a4729: Update year in LICENSE
- 9c786d0: Update dependencies
- Updated dependencies [3dc29d2]
- Updated dependencies [31f81fa]
- Updated dependencies [3e7ee18]
- Updated dependencies [f6a4729]
- Updated dependencies [cab8478]
- Updated dependencies [c2c0990]
- Updated dependencies [9c786d0]
- Updated dependencies [5984ed5]
  - haywire@0.1.0
