# parse-cwd

## 2.1.7

### Patch Changes

- 672457c: A command given `--cwd` twice fails, instead of ignoring both and running in the current directory, where barrelify could rewrite every barrel. `parseCwd` took the array it got for an options object without a `cwd`, and now rejects with a `TypeError`.
  
  `barrelify` and `load-populate-files` also print a `--cwd` that doesn't exist without a stack trace.

## 2.1.6

### Patch Changes

- 8811a78: A `cwd` that is neither a path nor a URL, such as a number, is refused with a `TypeError`. It used to be ignored, and `process.cwd()` returned in its place. A `URL` of another realm or library, such as jsdom's, now works, where it was ignored too.
- 611118b: The package has more keywords on npm, for the words people search for.

## 2.1.5

### Patch Changes

- 807b5f9: README: state the supported Node.js version, and that the options object's `cwd` accepts `null` (the exported `Directory` type).
- 5710406: Type-check the README's examples against the package's types.
- 46bec35: `package.json` `types` names the declaration file (`.d.ts`), rather than the JavaScript file beside it. TypeScript resolved both to the same declarations, so nothing changes for consumers.

## 2.1.4

### Patch Changes

- 4de8746: - A directory given as a `file:` URL (a `URL` or a string) resolves without its trailing slash, the same as the path form.

## 2.1.3

### Patch Changes

- 61f7f7d: Only a path that doesn't exist (`ENOENT`, or `ENOTDIR` when part of it is a file) rejects with `Directory not found`, now with the `stat` error as its `cause`. Any other failure, such as permission denied, rejects with the original error instead of claiming the directory is missing.

## 2.1.2

### Patch Changes

- 9e82d20: Rewrite the README (and WHY file, where there is one) to introduce the problem before the package, in plainer prose.

## 2.1.1

### Patch Changes

- a66d307: Require Node.js 22.12.0 or later (`engines.node` was `>=22`). 22.12.0 is the oldest Node.js where the test runner starts, since mocha needs `require()` of ES modules, so it is the oldest version the package is tested on. Nothing changed for Node.js 22.12 and later.

## 2.1.0

### Minor Changes

- 8461cca: Supports Node.js 22: `engines.node` is now `>=22`, down from `>=24`. The package uses no API newer than Node.js 22 has, and is built and tested against it.

## 2.0.3

### Patch Changes

- d940d01: Document in the README that a path that does not exist is rejected, including a file name whose parent exists.

## 2.0.2

### Patch Changes

- d253201: Resolve with TypeScript's `bundler` module resolution. The package was only exported under the `node` condition, which `bundler` resolution doesn't use, so `import { parseCwd } from 'parse-cwd'` failed to type-check there.

## 2.0.1

### Patch Changes

- 15f5262: Fix README links that were broken on npm: relative links (such as WHY files and sibling packages) are now absolute, table-of-contents anchors match their headings, LICENSE badges point at the right path, and `repository` now names the package's directory in the monorepo.

## 2.0.0

### Major Changes

- eaae490: Increase node engine requirement

### Patch Changes

- 2ae16b8: Update READMEs to be more agent friendly

## 1.1.2

### Patch Changes

- 9694f33: Bump dependencies

## 1.1.1

### Patch Changes

- 282a5b7: Bump license version
- 75d9ae4: Migrate to using per-package eslint CLI instead of Nx plugin

## 1.1.0

### Minor Changes

- 687a26a: Publish type of ParseCwd

### Patch Changes

- 18cfe17: Add dev dependency on pnpm-dedicated-lockfile
- efd163f: Remove local files from publishing
- 37b2ec5: Move from nx-tsc to swc + tsc CLI
- 36d1c12: Bump dependencies

## 1.0.13

### Patch Changes

- e718f38: Update dependencies

## 1.0.12

### Patch Changes

- bcd9e61: Bump dependencies

## 1.0.11

### Patch Changes

- 3b3f77f: Bump dependencies
- 3285cb6: Bump biome version
- 9b58c82: Bump typescript version
- 41a9b84: Remove unused nyc dependency

## 1.0.10

### Patch Changes

- 1de1659: Omit CHANGELOG from publish
- 725510a: Include npmignore ignore file

## 1.0.9

### Patch Changes

- 31f81fa: Internal dependency updates
- 3e7ee18: Dependency bumps
- f6a4729: Update year in LICENSE
- 9c786d0: Update dependencies
