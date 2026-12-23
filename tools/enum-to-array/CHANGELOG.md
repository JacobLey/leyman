# enum-to-array

## 2.1.5

### Patch Changes

- 611118b: The package has more keywords on npm, for the words people search for.

## 2.1.4

### Patch Changes

- c0d3416: README: state the supported Node.js version.
- dd56f2c: Type-check the README's examples against the package's types.
- 46bec35: `package.json` `types` names the declaration file (`.d.ts`), rather than the JavaScript file beside it. TypeScript resolved both to the same declarations, so nothing changes for consumers.

## 2.1.3

### Patch Changes

- 4de8746: - Type a `Record<string, number>` (or any index signature) as an array of its key and value types, and an interface whose properties are all optional as an array of its members, instead of `[]`.
  - Numeric keys are typed as the strings `Object.keys` returns (`'1'`, not `1`), and an `as const` object's numeric keys are no longer left out.

## 2.1.2

### Patch Changes

- 9e82d20: Rewrite the README (and WHY file, where there is one) to introduce the problem before the package, in plainer prose.

## 2.1.1

### Patch Changes

- a66d307: Require Node.js 22.12.0 or later (`engines.node` was `>=22`). 22.12.0 is the oldest Node.js where the test runner starts, since mocha needs `require()` of ES modules, so it is the oldest version the package is tested on. Nothing changed for Node.js 22.12 and later.

## 2.1.0

### Minor Changes

- 8461cca: Supports Node.js 22: `engines.node` is now `>=22`, down from `>=24`. The package uses no API newer than Node.js 22 has, and is built and tested against it.

## 2.0.2

### Patch Changes

- f5042a8: Accepts an object typed with an `interface`: the parameter is constrained to `object` rather than `Record<string, unknown>`.
- 5a86615: Document accepted inputs, result types and ordering in the README, and fix the `enumToValues` JSDoc example.

## 2.0.1

### Patch Changes

- 7e20a6d: Stop dropping string members whose value is the name of a numeric member (e.g. `enum E { B = 1, A = 'B' }` now returns both `B` and `A`).
- 15f5262: Fix README links that were broken on npm: relative links (such as WHY files and sibling packages) are now absolute, table-of-contents anchors match their headings, LICENSE badges point at the right path, and `repository` now names the package's directory in the monorepo.

## 2.0.0

### Major Changes

- eaae490: Increase node engine requirement

### Patch Changes

- 2ae16b8: Update READMEs to be more agent friendly

## 1.1.16

### Patch Changes

- 9694f33: Bump dependencies

## 1.1.15

### Patch Changes

- 282a5b7: Bump license version
- 75d9ae4: Migrate to using per-package eslint CLI instead of Nx plugin

## 1.1.14

### Patch Changes

- 18cfe17: Add dev dependency on pnpm-dedicated-lockfile
- efd163f: Remove local files from publishing
- 37b2ec5: Move from nx-tsc to swc + tsc CLI
- 36d1c12: Bump dependencies

## 1.1.13

### Patch Changes

- e718f38: Update dependencies

## 1.1.12

### Patch Changes

- bcd9e61: Bump dependencies

## 1.1.11

### Patch Changes

- 3b3f77f: Bump dependencies
- 3285cb6: Bump biome version
- 9b58c82: Bump typescript version

## 1.1.10

### Patch Changes

- 1de1659: Omit CHANGELOG from publish
- 725510a: Include npmignore ignore file

## 1.1.9

### Patch Changes

- 31f81fa: Internal dependency updates
- 3e7ee18: Dependency bumps
- f6a4729: Update year in LICENSE
- 9c786d0: Update dependencies
