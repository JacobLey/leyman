# Change Log

## 4.4.1

### Patch Changes

- 98e5f5e: A script that calls `process.exit()` from work a `beforeExit` listener started is no longer said to have ended before its `main()` did, with exit code 13. It was when that work finished before Node's event loop came around once, as a timer that was already due or a server starting to listen does.

## 4.4.0

### Minor Changes

- 725e28b: A script whose `main()` never settles no longer ends as if it succeeded. When Node.js runs out of work while `main()` is still waiting, a message says so and the process exits with code 13, as Node.js does for a top-level `await`. A script that means to end there can call `process.exit()` or set `process.exitCode`.
  
  After an `ExpectedError` the process now exits with code 1 even with a timer running or a connection open, which used to keep it alive. It exits once everything written to stdout and stderr is out, also to a slow pipe.

### Patch Changes

- 611118b: The package has more keywords on npm, for the words people search for.
- 725e28b: A script runs however it is named to Node.js. `node ./dist/cli` (without the extension) and `node ./dist` (a directory with an `index.js`) used to do nothing, and exit with code 0.
- Updated dependencies [611118b]
  - default-import@3.1.5

## 4.3.1

### Patch Changes

- 5093e4b: README: say how `argv` is read in a packaged Electron app.
- 4eacba9: The README showed the default and named `EntryScript` imports in one example, which declares `EntryScript` twice; they are now separate examples, and every example is type-checked against the package's types.
- 46bec35: `package.json` `types` names the declaration file (`.d.ts`), rather than the JavaScript file beside it. TypeScript resolved both to the same declarations, so nothing changes for consumers.
- Updated dependencies [5285578]
- Updated dependencies [92bd7cd]
- Updated dependencies [46bec35]
  - default-import@3.1.4

## 4.3.0

### Minor Changes

- 4de8746: - Add `ExpectedError`, for a failure the user caused. When `main` rejects with one, its message and `cause` chain are printed without a stack, and the process exits with code 1.
  - An entry point that exports an `EntryScript` by name but has no default export fails, saying to export it as the default, instead of exiting with code 0 having run nothing.
  - `MainNotImplementedError`'s message names the class, whether the static or the instance `main` was called, and how to fix it.

### Patch Changes

- Updated dependencies [4de8746]
  - default-import@3.1.3

## 4.2.2

### Patch Changes

- 9e82d20: Rewrite the README (and WHY file, where there is one) to introduce the problem before the package, in plainer prose.
- Updated dependencies [9e82d20]
  - default-import@3.1.2

## 4.2.1

### Patch Changes

- a66d307: Require Node.js 22.12.0 or later (`engines.node` was `>=22`). 22.12.0 is the oldest Node.js where the test runner starts, since mocha needs `require()` of ES modules, so it is the oldest version the package is tested on. Nothing changed for Node.js 22.12 and later.
- Updated dependencies [a66d307]
  - default-import@3.1.1

## 4.2.0

### Minor Changes

- 8461cca: Supports Node.js 22: `engines.node` is now `>=22`, down from `>=24`. The package uses no API newer than Node.js 22 has, and is built and tested against it.

### Patch Changes

- Updated dependencies [8461cca]
  - default-import@3.1.0

## 4.1.2

### Patch Changes

- dc1bbaa: Document how `main` is invoked (default export of the entry point, re-exporting shims, unhandled rejection on error), `MainNotImplementedError`, and the Node.js version.
- 7e4c3b2: `homepage` points at the package's docs site page, which the README links too.
- Updated dependencies [a3be118]
  - default-import@3.0.2

## 4.1.1

### Patch Changes

- c610446: `main()` runs when the entry script's path contains characters that mean something else in a URL, like `#` or `%`. It used to silently not run.

## 4.1.0

### Minor Changes

- 6fc113c: `MainNotImplementedError` accepts `ErrorOptions` (such as `cause`) as an optional second argument, like `Error`.

## 4.0.1

### Patch Changes

- 15f5262: Fix README links that were broken on npm: relative links (such as WHY files and sibling packages) are now absolute, table-of-contents anchors match their headings, LICENSE badges point at the right path, and `repository` now names the package's directory in the monorepo.
- Updated dependencies [15f5262]
  - default-import@3.0.1

## 4.0.0

### Major Changes

- eaae490: Increase node engine requirement

### Patch Changes

- 2ae16b8: Update READMEs to be more agent friendly
- Updated dependencies [eaae490]
- Updated dependencies [2ae16b8]
  - default-import@3.0.0

## 3.0.9

### Patch Changes

- 2dfcf0d: Refactor dependencies to not require pnpmfile
- 9694f33: Bump dependencies
- Updated dependencies [2dfcf0d]
- Updated dependencies [9694f33]
  - default-import@2.0.8

## 3.0.8

### Patch Changes

- 282a5b7: Bump license version
- 75d9ae4: Migrate to using per-package eslint CLI instead of Nx plugin
- Updated dependencies [282a5b7]
- Updated dependencies [75d9ae4]
  - default-import@2.0.7

## 3.0.7

### Patch Changes

- 18cfe17: Add dev dependency on pnpm-dedicated-lockfile
- efd163f: Remove local files from publishing
- 37b2ec5: Move from nx-tsc to swc + tsc CLI
- 36d1c12: Bump dependencies
- Updated dependencies [18cfe17]
- Updated dependencies [efd163f]
- Updated dependencies [37b2ec5]
- Updated dependencies [36d1c12]
  - default-import@2.0.5

## 3.0.6

### Patch Changes

- e718f38: Update dependencies
- Updated dependencies [e718f38]
  - default-import@2.0.4

## 3.0.5

### Patch Changes

- bcd9e61: Bump dependencies
- Updated dependencies [bcd9e61]
  - default-import@2.0.3

## 3.0.4

### Patch Changes

- 3b3f77f: Bump dependencies
- 3285cb6: Bump biome version
- 9b58c82: Bump typescript version
- ff72123: Bump typescript eslint, apply/ignore rules
- Updated dependencies [3b3f77f]
- Updated dependencies [3285cb6]
- Updated dependencies [9b58c82]
  - default-import@2.0.2

## 3.0.3

### Patch Changes

- 1de1659: Omit CHANGELOG from publish
- 725510a: Include npmignore ignore file
- Updated dependencies [1de1659]
- Updated dependencies [725510a]
  - default-import@2.0.1

## 3.0.2

### Patch Changes

- Updated dependencies [2bef161]
  - default-import@2.0.0

## 3.0.1

### Patch Changes

- Updated dependencies [c5b98b0]
  - default-import@1.1.7

## 3.0.0

### Major Changes

- f9e63fa: Single run method instead of lifecycle management

### Patch Changes

- 4cbcb04: Handle electron argv
- 6467d6f: Expose error type for failure to implement main()
- 31f81fa: Internal dependency updates
- 3e7ee18: Dependency bumps
- f6a4729: Update year in LICENSE
- 9c786d0: Update dependencies
- 5984ed5: Add references to haywire-launcher
- Updated dependencies [31f81fa]
- Updated dependencies [3e7ee18]
- Updated dependencies [f6a4729]
- Updated dependencies [9c786d0]
  - default-import@1.1.6

## 2.1.0

### Added

Expose `run()` method for executing script lifecycle directly, in cases where the "executable" is not actually exported at the top-level.

## 2.0.0

### Changed

[`StaticEmitter`](https://www.npmjs.com/package/static-emitter) has been updated to extend `EventTarget` rather than `EventEmitter`, for environment-agnostic usage.

This comes with a slight change to the event declaration/emitting interface, which is a breaking change.
