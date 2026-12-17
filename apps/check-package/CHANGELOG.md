# @leyman/check-package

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
