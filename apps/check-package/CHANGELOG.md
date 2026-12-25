# @leyman/check-package

## 0.7.1

### Patch Changes

- d9d2b17: Update dependencies: `ignore@7.0.18`, `fast-equals@6.4.4` (each where the package uses it)

## 0.7.0

### Minor Changes

- fa7c91d: `UPGRADING.md` is one of the paths that are never published by default, like `CHANGELOG.md`, for notes on moving between versions that the README links in the repository. A package that has the file no longer needs `--not-published UPGRADING.md`. One that publishes it is now reported: take it out of `files`, or accept the problem with `--accept`.

### Patch Changes

- Updated dependencies [672457c]
  - parse-cwd@2.1.7

## 0.6.0

### Minor Changes

- 8cd41e1: A problem that is how the package is meant to be can be accepted with a reason, by `--accept <file>` or the `accept` option, and no longer fails the check. An accepted problem that isn't found any more does.
- f3f7b07: Reports a module that the published JavaScript or `.d.ts` files import, but that isn't there once the package is installed: a package only in `devDependencies`, or a relative file that `files` leaves out. Both work in the workspace, so nothing noticed until a user installed it. It follows the imports from the entry points, and leaves out modules that may be missing, such as one loaded in a `try` with a `catch`.
- ae14727: A README that npm would cut off is reported. npm shows only the first 65,536 characters of one, so the end of a longer README, often its API reference, is missing from the package's page. Like any other problem, it can be accepted with `--accept`.

### Patch Changes

- 08fd7dc: Packages that are fine no longer fail:
  
  - `engines.node` can be any range with an oldest version, like `^20.19.0 || >=22.12.0`. Only `>=` was accepted.
  - A package with only a `bin` needs no types, and an export that isn't code, like `./styles.css`, isn't resolved as a module.
  - A `prepack` or `prepare` script can print to stdout, which failed with a `SyntaxError`. When such a script fails, its output is in the error.
  - A directory with nothing for Git to track, like a cache that ignores itself, doesn't have to be published.
  
  `.gitignore` rules match case exactly, as in Git on Linux, so an unpublished `Logs/` isn't hidden by a `logs` rule. Are The Types Wrong's problems name the file and import they are about, once for all the resolutions they are found under, and an error of `tsc` leaves out the list of every declaration.
- Updated dependencies [8811a78]
- Updated dependencies [725e28b]
- Updated dependencies [611118b]
- Updated dependencies [725e28b]
  - parse-cwd@2.1.6
  - entry-script@4.4.0

## 0.5.0

### Minor Changes

- b591583: The peer ranges check reads pnpm's `:peer` overrides (`"<dependency>><peer>:peer": "<range>"` in `overrides`), which pnpm 12.28 recommends over `peerDependencyRules`: a range one puts in place of the dependency's declared range, or a peer it removes with `-`, counts as declared, and is printed as a note like the allowed versions are.

### Patch Changes

- 492312f: Update dependencies: ci-info@4.5.0, fast-equals@6.4.3, ignore@7.0.17, semver@7.8.6, yargs@18.2.1

## 0.4.1

### Patch Changes

- 1296c12: Document in the README that the CLI also prints why and exits with 1 when the package directory or its `package.json` is missing, as `checkPackage` rejects with `CheckPackageDirectoryError`.

## 0.4.0

### Minor Changes

- a9fbd11: A missing package directory, or a `package.json` that's missing or isn't a JSON object, rejects with the new `CheckPackageDirectoryError` (a `CheckPackageError`), rather than a plain error, so the CLI prints its message without a stack trace.
- 6f9e813: `checkPackage` rejects with the new `CheckPackagePackError` when packing fails (the package manager isn't installed, or its `pack` exits with an error), with the `execFile` error as its `cause`, rather than with that raw error. The CLI prints the message of any `CheckPackageError`, such as no lockfile found, without a stack trace.

### Patch Changes

- febfefb: README: state the Node.js version, and that a failure to pack rejects with the package manager's error rather than a `CheckPackageError`.
- 46bec35: `package.json` `types` names the declaration file (`.d.ts`), rather than the JavaScript file beside it. TypeScript resolved both to the same declarations, so nothing changes for consumers.
- Updated dependencies [5093e4b]
- Updated dependencies [807b5f9]
- Updated dependencies [4eacba9]
- Updated dependencies [5710406]
- Updated dependencies [46bec35]
  - entry-script@4.3.1
  - parse-cwd@2.1.5

## 0.3.0

### Minor Changes

- 4de8746: - When every Node.js version `engines.node` allows can `require()` an ES module (`>=22.12.0` or `^20.19.0`), no profile checks the `node10` resolution or reports a `require` that resolves to ESM.
  - Check each peer range against the ranges the package's runtime dependencies declare for the same peer. A peer range allowing versions outside them is reported with both ranges, e.g. `typescript: *` beside typescript-eslint's `>=4.8.4 <6.1.0`.
  - Peer ranges are read from the packed `package.json`, with `workspace:` and `catalog:` versions resolved as pnpm publishes them.
  - With pnpm, a matching `peerDependencyRules.allowedVersions` entry (`"<dependency>><peer>": "<range>"`) counts as declared, and is printed as a suggestion so the exception stays visible.

### Patch Changes

- 4de8746: - The published-files check no longer reports what npm and pnpm never pack (`.npmrc`, `node_modules`, lockfiles), and never publishes `.github` or `pnpm-workspace.yaml` by default. A package that is its own repository no longer needs `--not-published` for them.
- Updated dependencies [4de8746]
- Updated dependencies [4de8746]
  - entry-script@4.3.0
  - parse-cwd@2.1.4

## 0.2.0

### Minor Changes

- 036748d: A package with no entry point (no `main`, `exports`, `bin`, `module`, `types` or `typings`, and no root `index.js`) is checked as files only: its published files and publint. Are The Types Wrong, the declarations check, `@types/node` and `--floor-tsconfig` are skipped, and `engines.node` is optional, though a floor it names must still be supported by its runtime dependencies. `checkPackage()` returns `filesOnly` to say so.

### Patch Changes

- 2fa29d4: Order the support floor and published files problems by UTF-16 code unit rather than English collation, so the order is the same everywhere (`Zeta` before `alpha`, `a-b` before `a_b`).
- d09f6d5: Accept a package in a directory of the workspace root whose name starts with `..` (such as `..data`), which was rejected as outside the root.
- 515913c: Follow Git when `.gitignore` files disagree: the deepest one with a matching rule decides, so a package's `.gitignore` can re-include (`!keep`) a path one above it ignores, and the published files check then reports it.
- d59b3b9: Throw a `CheckPackageTscError` when `tsc` can't be run (it isn't at the `--tsc` path, prints no version, crashes, or is killed) instead of reporting no declaration problems.
- Updated dependencies [61f7f7d]
  - parse-cwd@2.1.3

## 0.1.1

### Patch Changes

- 9c82c6d: Rewrite the README (and WHY file, where there is one) to introduce the problem before the package, in plainer prose.
- Updated dependencies [9e82d20]
  - entry-script@4.2.2
  - parse-cwd@2.1.2

## 0.1.0

### Minor Changes

- d836bd1: First release: checks a package exactly as it would be published, with publint, Are The Types Wrong, a strict typecheck of its declarations, its Node.js support floor and an allow-list of published files. A CLI (`check-package`) and `checkPackage()`. Supports Node.js 22.12 and newer.
