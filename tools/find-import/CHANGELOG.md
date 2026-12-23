# find-import

## 2.2.6

### Patch Changes

- 75749ad: A search on Windows reaches the root of `cwd`'s own drive. It used to stop at the root of the drive the process runs on, so on any other drive it found nothing.
  
  `cwd` is also found inside `startAt` when either is given through a symbolic link, which used to give `null`.
- 611118b: The package has more keywords on npm, for the words people search for.
- Updated dependencies [8811a78]
- Updated dependencies [611118b]
  - parse-cwd@2.1.6

## 2.2.5

### Patch Changes

- b8f023a: `findImport` accepts a readonly list of file names, such as one declared `as const`.
- e861ab7: README: state the supported Node.js version.
- 6ec7ef3: The README's example reads `content` and `filePath` from `findImport`'s result without allowing for `null`, which fails to compile under `strict`; it now uses optional chaining.
- 46bec35: `package.json` `types` names the declaration file (`.d.ts`), rather than the JavaScript file beside it. TypeScript resolved both to the same declarations, so nothing changes for consumers.
- Updated dependencies [807b5f9]
- Updated dependencies [5710406]
- Updated dependencies [46bec35]
  - parse-cwd@2.1.5

## 2.2.4

### Patch Changes

- 4de8746: - A `.json` file is read and parsed on every call rather than imported through the module cache, so a later call sees edits and each call gets its own object. JS files are still cached by Node.js.
- Updated dependencies [4de8746]
  - parse-cwd@2.1.4

## 2.2.3

### Patch Changes

- fcf2459: `findImport` returns `null` when `cwd` is not inside `startAt`, as documented. It used to still search `cwd` itself.
- aa84269: A directory whose name starts with `..` (such as `..cache`) no longer stops the search as if it were outside `startAt`.
- Updated dependencies [61f7f7d]
  - parse-cwd@2.1.3

## 2.2.2

### Patch Changes

- 9e82d20: Rewrite the README (and WHY file, where there is one) to introduce the problem before the package, in plainer prose.
- Updated dependencies [9e82d20]
  - parse-cwd@2.1.2

## 2.2.1

### Patch Changes

- a66d307: Require Node.js 22.12.0 or later (`engines.node` was `>=22`). 22.12.0 is the oldest Node.js where the test runner starts, since mocha needs `require()` of ES modules, so it is the oldest version the package is tested on. Nothing changed for Node.js 22.12 and later.
- Updated dependencies [a66d307]
  - parse-cwd@2.1.1

## 2.2.0

### Minor Changes

- 8461cca: Supports Node.js 22: `engines.node` is now `>=22`, down from `>=24`. The package uses no API newer than Node.js 22 has, and is built and tested against it.

### Patch Changes

- Updated dependencies [8461cca]
  - parse-cwd@2.1.0

## 2.1.1

### Patch Changes

- a7b6ad5: Document the shape of `content`, the rejection for a missing `cwd`, and `startAt` bounds in the README.
- Updated dependencies [d940d01]
  - parse-cwd@2.0.3

## 2.1.0

### Minor Changes

- 2d19550: A matching file that exists but fails to load (e.g. invalid JSON, or a module that throws) now rejects with `Failed to load <path>`, with the original error as its `cause`. It used to be skipped silently, so the search moved on to another directory and could return a different file. Only missing files are skipped.

### Patch Changes

- 2d9f74f: Files in a directory whose path contains characters that mean something else in a URL, like `#` or `%`, are found. They used to be skipped as if missing. JSON files are now loaded with a native JSON import instead of `require`.

## 2.0.1

### Patch Changes

- 15f5262: Fix README links that were broken on npm: relative links (such as WHY files and sibling packages) are now absolute, table-of-contents anchors match their headings, LICENSE badges point at the right path, and `repository` now names the package's directory in the monorepo.
- Updated dependencies [15f5262]
  - parse-cwd@2.0.1

## 2.0.0

### Major Changes

- eaae490: Increase node engine requirement

### Patch Changes

- 2ae16b8: Update READMEs to be more agent friendly
- Updated dependencies [eaae490]
- Updated dependencies [2ae16b8]
  - parse-cwd@2.0.0

## 1.0.14

### Patch Changes

- 9694f33: Bump dependencies
- Updated dependencies [9694f33]
  - parse-cwd@1.1.2

## 1.0.13

### Patch Changes

- 282a5b7: Bump license version
- 75d9ae4: Migrate to using per-package eslint CLI instead of Nx plugin
- Updated dependencies [282a5b7]
- Updated dependencies [75d9ae4]
  - parse-cwd@1.1.1

## 1.0.12

### Patch Changes

- 18cfe17: Add dev dependency on pnpm-dedicated-lockfile
- efd163f: Remove local files from publishing
- 37b2ec5: Move from nx-tsc to swc + tsc CLI
- 36d1c12: Bump dependencies
- Updated dependencies [18cfe17]
- Updated dependencies [687a26a]
- Updated dependencies [efd163f]
- Updated dependencies [37b2ec5]
- Updated dependencies [36d1c12]
  - parse-cwd@1.1.0

## 1.0.11

### Patch Changes

- e718f38: Update dependencies
- Updated dependencies [e718f38]
  - parse-cwd@1.0.13

## 1.0.10

### Patch Changes

- bcd9e61: Bump dependencies
- Updated dependencies [bcd9e61]
  - parse-cwd@1.0.12

## 1.0.9

### Patch Changes

- 3b3f77f: Bump dependencies
- 3285cb6: Bump biome version
- 9b58c82: Bump typescript version
- Updated dependencies [3b3f77f]
- Updated dependencies [3285cb6]
- Updated dependencies [9b58c82]
- Updated dependencies [41a9b84]
  - parse-cwd@1.0.11

## 1.0.8

### Patch Changes

- 1de1659: Omit CHANGELOG from publish
- 725510a: Include npmignore ignore file
- Updated dependencies [1de1659]
- Updated dependencies [725510a]
  - parse-cwd@1.0.10

## 1.0.7

### Patch Changes

- 31f81fa: Internal dependency updates
- 3e7ee18: Dependency bumps
- f6a4729: Update year in LICENSE
- 9c786d0: Update dependencies
- Updated dependencies [31f81fa]
- Updated dependencies [3e7ee18]
- Updated dependencies [f6a4729]
- Updated dependencies [9c786d0]
  - parse-cwd@1.0.9
