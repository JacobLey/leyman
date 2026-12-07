# punycode-esm

## 2.1.3

### Patch Changes

- ff0cbcc: README: state the supported Node.js version.
- 0ed64be: Type-check the README's examples against the package's types.
- 46bec35: `package.json` `types` names the declaration file (`.d.ts`), rather than the JavaScript file beside it. TypeScript resolved both to the same declarations, so nothing changes for consumers.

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

- fbd65a9: Document thrown errors and IDNA limits of `toASCII` and `toUnicode` in the README.

## 2.0.1

### Patch Changes

- 15f5262: Fix README links that were broken on npm: relative links (such as WHY files and sibling packages) are now absolute, table-of-contents anchors match their headings, LICENSE badges point at the right path, and `repository` now names the package's directory in the monorepo.

## 2.0.0

### Major Changes

- eaae490: Increase node engine requirement

### Minor Changes

- 82927ff: Sync with upstream punycode.js v2.3.1: do not encode U+007F DEL, do not decode non-alphanumeric ASCII in Punycode labels, and throw `Invalid input` (rather than overflow) for invalid digits. Add Credit section to README.

### Patch Changes

- 2ae16b8: Update READMEs to be more agent friendly

## 1.0.15

### Patch Changes

- 9694f33: Bump dependencies

## 1.0.14

### Patch Changes

- 282a5b7: Bump license version
- 75d9ae4: Migrate to using per-package eslint CLI instead of Nx plugin

## 1.0.13

### Patch Changes

- 18cfe17: Add dev dependency on pnpm-dedicated-lockfile
- efd163f: Remove local files from publishing
- 37b2ec5: Move from nx-tsc to swc + tsc CLI
- 36d1c12: Bump dependencies

## 1.0.12

### Patch Changes

- e718f38: Update dependencies

## 1.0.11

### Patch Changes

- bcd9e61: Bump dependencies
- 24d8e87: Enforce no-magic numbers/strings
- 1387a8c: Bump sonarjs eslint and fix/ignore issues

## 1.0.10

### Patch Changes

- 3b3f77f: Bump dependencies
- 3285cb6: Bump biome version
- 9b58c82: Bump typescript version

## 1.0.9

### Patch Changes

- 1de1659: Omit CHANGELOG from publish
- 725510a: Include npmignore ignore file

## 1.0.7

### Patch Changes

- 31f81fa: Internal dependency updates
- 3e7ee18: Dependency bumps
- f6a4729: Update year in LICENSE
- 9c786d0: Update dependencies
