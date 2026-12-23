# Change Log

## 3.1.5

### Patch Changes

- 611118b: The description on npm, and the first line of the README, say what the package does and what for.

## 3.1.4

### Patch Changes

- 5285578: README: state the supported Node.js version.
- 92bd7cd: Type-check the README's examples against the package's types.
- 46bec35: `package.json` `types` names the declaration file (`.d.ts`), rather than the JavaScript file beside it. TypeScript resolved both to the same declarations, so nothing changes for consumers.

## 3.1.3

### Patch Changes

- 4de8746: - A module whose default export is `null` or `undefined` is unwrapped to that value, as the return type says, rather than returned as the whole module.

## 3.1.2

### Patch Changes

- 9e82d20: Rewrite the README (and WHY file, where there is one) to introduce the problem before the package, in plainer prose.

## 3.1.1

### Patch Changes

- a66d307: Require Node.js 22.12.0 or later (`engines.node` was `>=22`). 22.12.0 is the oldest Node.js where the test runner starts, since mocha needs `require()` of ES modules, so it is the oldest version the package is tested on. Nothing changed for Node.js 22.12 and later.

## 3.1.0

### Minor Changes

- 8461cca: Supports Node.js 22: `engines.node` is now `>=22`, down from `>=24`. The package uses no API newer than Node.js 22 has, and is built and tested against it.

## 3.0.2

### Patch Changes

- a3be118: Document in the README exactly which values `defaultImport` unwraps at runtime.

## 3.0.1

### Patch Changes

- 15f5262: Fix README links that were broken on npm: relative links (such as WHY files and sibling packages) are now absolute, table-of-contents anchors match their headings, LICENSE badges point at the right path, and `repository` now names the package's directory in the monorepo.

## 3.0.0

### Major Changes

- eaae490: Increase node engine requirement

### Patch Changes

- 2ae16b8: Update READMEs to be more agent friendly

## 2.0.8

### Patch Changes

- 2dfcf0d: Refactor dependencies to not require pnpmfile
- 9694f33: Bump dependencies

## 2.0.7

### Patch Changes

- 282a5b7: Bump license version
- 75d9ae4: Migrate to using per-package eslint CLI instead of Nx plugin

## 2.0.5

### Patch Changes

- 18cfe17: Add dev dependency on pnpm-dedicated-lockfile
- efd163f: Remove local files from publishing
- 37b2ec5: Move from nx-tsc to swc + tsc CLI
- 36d1c12: Bump dependencies

## 2.0.4

### Patch Changes

- e718f38: Update dependencies

## 2.0.3

### Patch Changes

- bcd9e61: Bump dependencies

## 2.0.2

### Patch Changes

- 3b3f77f: Bump dependencies
- 3285cb6: Bump biome version
- 9b58c82: Bump typescript version

## 2.0.1

### Patch Changes

- 1de1659: Omit CHANGELOG from publish
- 725510a: Include npmignore ignore file

## 2.0.0

### Major Changes

- 2bef161: Stop supporting Node<20

The [current active version](https://nodejs.org/en/about/previous-releases#release-schedule) is 20.
So long as you keep up with NodeJS releases, there are no other breaking changes with this release.

## 1.1.7

### Patch Changes

- c5b98b0: Revert node engines to original value
  https://github.com/JacobLey/leyman/issues/1

## 1.1.6

### Patch Changes

- 31f81fa: Internal dependency updates
- 3e7ee18: Dependency bumps
- f6a4729: Update year in LICENSE
- 9c786d0: Update dependencies

## 1.1.0

### Added

Better type inference of "true" default import. The input type of `defaultImport` is now just a plain generic, and the response is explicitly calculated in the return-type.

Before response was auto-inferred based on various input shapes, which was not always reliable.

### Changed

Internally tests now assert the type of the response, as well as actual JS response (via [expect-type](https://www.npmjs.com/package/expect-type) and [Chai](https://www.npmjs.com/package/chai)).
