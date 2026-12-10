# weighted-rendezvous-hash

## 0.3.2

### Patch Changes

- d760ede: Point the package's homepage at its new docs site pages, which have a getting started guide and the full API, and link them from the README. The README's example says `moved()` returns about `0.25`, since floating point gives `0.24999999999999994`. The README describes the cost of a lookup by what it computes, in place of a timing that no benchmark backs.
- Updated dependencies [9ca6153]
  - constant-consistent-hash@0.3.5

## 0.3.1

### Patch Changes

- 164c439: `moved()` returns exactly `0` when no key can move (the same nodes, or every size scaled alike), where shares that don't sum to exactly 1 in floating point, such as seven nodes of equal size, left about `1e-16`.
- 46bec35: `package.json` `types` names the declaration file (`.d.ts`), rather than the JavaScript file beside it. TypeScript resolved both to the same declarations, so nothing changes for consumers.
- Updated dependencies [26dd879]
- Updated dependencies [db00425]
- Updated dependencies [82f2e68]
- Updated dependencies [46bec35]
  - constant-consistent-hash@0.3.4

## 0.3.0

### Minor Changes

- 4de8746: - `share(name)` throws a `RangeError` for a name no node has, where it returned `0`. A node of size `0` still has a share of `0`.

### Patch Changes

- 4de8746: - Reject a node name that isn't well-formed Unicode (a lone surrogate) with a `RangeError` naming the node, since it could hash the same as another name.
- Updated dependencies [4de8746]
  - constant-consistent-hash@0.3.3

## 0.2.3

### Patch Changes

- Updated dependencies [822e6e2]
  - constant-consistent-hash@0.3.0

## 0.2.2

### Patch Changes

- 9c82c6d: Rewrite the README (and WHY file, where there is one) to introduce the problem before the package, in plainer prose.
- Updated dependencies [9c82c6d]
  - constant-consistent-hash@0.2.3

## 0.2.1

### Patch Changes

- a66d307: Require Node.js 22.12.0 or later (`engines.node` was `>=22`). 22.12.0 is the oldest Node.js where the test runner starts, since mocha needs `require()` of ES modules, so it is the oldest version the package is tested on. Nothing changed for Node.js 22.12 and later.
- Updated dependencies [a66d307]
  - constant-consistent-hash@0.2.2

## 0.2.0

### Minor Changes

- 8461cca: Supports Node.js 22: `engines.node` is now `>=22`, down from `>=24`. The package uses no API newer than Node.js 22 has, and is built and tested against it.

### Patch Changes

- Updated dependencies [8461cca]
  - constant-consistent-hash@0.2.0

## 0.1.2

### Patch Changes

- 37616d3: Document the size limit, the errors from `update`, and the module format in the README.

## 0.1.1

### Patch Changes

- d022dff: `moved(next)` throws a `TypeError` that says what's wrong when `next` wasn't built by `createRendezvousHash`, such as a hash from another installed copy of the package. It used to fail with "Cannot read properties of undefined".

## 0.1.0

### Minor Changes

- 0a4ec52: Initial release: `createRendezvousHash(nodes, options?)` assigns keys to weighted nodes with weighted rendezvous hashing. Nodes are any set of names with integer sizes, in any order, and only their proportions matter. Adding, removing or resizing any node moves few keys: an added or grown node only takes keys, and a removed or shrunk node only gives them up. `moved(next)` gives the expected fraction of keys a change moves.

### Patch Changes

- Updated dependencies [dc55aa9]
  - constant-consistent-hash@0.1.0
