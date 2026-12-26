# load-populate-files

## 3.0.1

### Patch Changes

- 2cf0d8e: For a merge conflict in the manual sections of a signed file, the command line says to resolve it there, rather than to pass `--force`, which would discard what both sides wrote.
- Updated dependencies [df6a09a]
- Updated dependencies [7b35b27]
- Updated dependencies [52ded8d]
  - populate-files@3.1.0

## 3.0.0

### Major Changes

- f4a1eec: Files are only written with the new `--write` flag. A command without it used to write on your machine. It now writes nothing there, and fails if a file is out of date, with a message that ends with how to write it. Add `--write`:
  
  ```sh
  load-populate-files --file-path ./dist/file-content.js --write
  ```
  
  Checking used to be the default in CI and writing anywhere else, so the same command did different things on different machines. It now checks everywhere. In CI, a command without a flag still checks, and `--no-check` and `--no-ci` still write. The exception is `--dry-run` without `--check`, which used to check in CI and now writes nothing and passes. Add `--check` if CI relied on it.
  
  For one command that writes on your machine and checks in CI, end it with `$(test -n "$CI" || echo --write)` in a POSIX shell. Or pass the new `--unsafe-check-in-ci`, which brings back the old default. It fails together with `--write`, `--check` or `--ci`, and so do `--write` and `--check` together.
  
  `loadAndPopulateFiles()` changed the same way: only `check: false` writes, and `unsafeCheckInCi: true` brings back the old default.
- 6c63527: A field of an entry other than `filePath`, `content`, `signed` and `manifestInputs` fails with a `LoadPopulateFilesError` that names the entry and the field. It used to be ignored, so `sign: true` in place of `signed: true` wrote an unsigned file, which later runs overwrote with any edits in it. Correct the field's name, or remove it.

### Patch Changes

- 672457c: A command given `--cwd` twice fails, instead of ignoring both and running in the current directory, where barrelify could rewrite every barrel. `parseCwd` took the array it got for an options object without a `cwd`, and now rejects with a `TypeError`.
  
  `barrelify` and `load-populate-files` also print a `--cwd` that doesn't exist without a stack trace.
- 51633c8: `--dry-run` prints each file that would be created, changed or removed, and why (`file-not-exist`, `content-changed` or `stale-file`). It printed nothing, so a preview looked the same whatever a run would do.
- Updated dependencies [a1e91bd]
- Updated dependencies [80994fe]
- Updated dependencies [672457c]
- Updated dependencies [0af602e]
- Updated dependencies [cd567d3]
  - populate-files@3.0.0
  - parse-cwd@2.1.7

## 2.1.4

### Patch Changes

- 611118b: The description on npm, and the first line of the README, say what the package does and what for.
- Updated dependencies [1352b39]
- Updated dependencies [90c7975]
- Updated dependencies [7990397]
- Updated dependencies [3e30fd0]
- Updated dependencies [e9642f5]
- Updated dependencies [d5ec540]
- Updated dependencies [0df48a1]
- Updated dependencies [f70904d]
- Updated dependencies [9e1eba2]
- Updated dependencies [d06bf4a]
- Updated dependencies [f55f74e]
- Updated dependencies [1687477]
- Updated dependencies [7544026]
- Updated dependencies [1a96250]
- Updated dependencies [ddcc6e2]
- Updated dependencies [52f62cb]
- Updated dependencies [e03c6e2]
- Updated dependencies [df31f19]
- Updated dependencies [4a93d79]
- Updated dependencies [cc01ec2]
- Updated dependencies [32886fc]
- Updated dependencies [32886fc]
- Updated dependencies [08ad5b0]
- Updated dependencies [130368c]
- Updated dependencies [29fffc5]
- Updated dependencies [8811a78]
- Updated dependencies [19f2d1e]
- Updated dependencies [611118b]
- Updated dependencies [eba7dbd]
- Updated dependencies [c6ffeeb]
- Updated dependencies [eb8a8f5]
- Updated dependencies [725e28b]
- Updated dependencies [611118b]
- Updated dependencies [caaddd0]
- Updated dependencies [725e28b]
- Updated dependencies [d138b73]
- Updated dependencies [fd1f46b]
- Updated dependencies [990f7f7]
- Updated dependencies [a8a2616]
  - juniper@2.11.0
  - populate-files@2.1.4
  - unknown-error@0.3.0
  - juniper-validator@0.8.2
  - parse-cwd@2.1.6
  - default-import@3.1.5
  - entry-script@4.4.0

## 2.1.3

### Patch Changes

- 492312f: Update dependencies: ci-info@4.5.0, fast-equals@6.4.3, ignore@7.0.17, semver@7.8.6, yargs@18.2.1
- Updated dependencies [492312f]
  - populate-files@2.1.3

## 2.1.2

### Patch Changes

- 90ad9e3: The README states the Node.js version it requires (24 or later), and that `LoadPopulateFilesError` is exported, with the config module's absolute `filePath`.
- Updated dependencies [a493b9b]
- Updated dependencies [14785de]
- Updated dependencies [5285578]
- Updated dependencies [5093e4b]
- Updated dependencies [b4c2335]
- Updated dependencies [c591f15]
- Updated dependencies [807b5f9]
- Updated dependencies [957e121]
- Updated dependencies [92bd7cd]
- Updated dependencies [4eacba9]
- Updated dependencies [430bdb3]
- Updated dependencies [17aae4d]
- Updated dependencies [5710406]
- Updated dependencies [103161c]
- Updated dependencies [374867b]
- Updated dependencies [46bec35]
  - juniper-validator@0.8.1
  - default-import@3.1.4
  - entry-script@4.3.1
  - juniper@2.10.1
  - parse-cwd@2.1.5
  - populate-files@2.1.1
  - unknown-error@0.2.5

## 2.1.1

### Patch Changes

- Updated dependencies [960e664]
- Updated dependencies [8a761cf]
- Updated dependencies [1dd48dc]
- Updated dependencies [a04a562]
- Updated dependencies [06df311]
  - juniper-validator@0.8.0
  - juniper@2.10.0

## 2.1.0

### Minor Changes

- 4de8746: - Add `LoadPopulateFilesError`, thrown when the config module is missing (`Config file not found: <path>`), has no default export, default-exports a function, or isn't a valid config.
  - An invalid config names every invalid entry and its problem, e.g. `- [1].filePath: must have required property 'filePath'`.
  - The CLI prints these errors, a failed `--ci` check and a file it won't overwrite without `--force` without a stack trace, and exits with code 1.

### Patch Changes

- Updated dependencies [4de8746]
- Updated dependencies [4de8746]
- Updated dependencies [4de8746]
- Updated dependencies [4de8746]
- Updated dependencies [4de8746]
- Updated dependencies [4de8746]
- Updated dependencies [4de8746]
- Updated dependencies [4de8746]
- Updated dependencies [4de8746]
  - default-import@3.1.3
  - entry-script@4.3.0
  - juniper@2.9.0
  - juniper-validator@0.7.0
  - parse-cwd@2.1.4
  - populate-files@2.1.0
  - unknown-error@0.2.4

## 2.0.0

### Major Changes

- b250760: `clean` without a `manifest` now throws a `TypeError` (the CLI's `--clean` without `--manifest` fails), instead of removing every file in `targetDir` that the run didn't write. With the default `targetDir` of `.`, that was the whole project, `.git` and `node_modules` included.
  
  To migrate, add a `manifest`: the first run adopts every file that is already up to date, without `force`, and from then on `clean` only removes files it wrote. Or pass `unsafeCleanUnlisted: true` (`--unsafe-clean-unlisted`) to keep the old behaviour on a directory that holds nothing but generated files. `unsafeCleanUnlisted` without `clean`, or with a `manifest`, also throws a `TypeError`.

### Patch Changes

- ad17037: Load the config file by its file URL, so an absolute Windows path (`C:\...`) or a path containing `#` or `%` loads instead of failing as "JS file not found".
- f9fdfe6: Only report "JS file not found" when the config file itself is missing. A config file that imports a missing module now fails with Node's own error, which names that module.
- d3786ed: Reword the `not-owned` ownership error so it fits both of its causes: `File <path> exists but is not marked as generated (not signed)` for a `signed` file, and `(not listed in the manifest)` for an unsigned file with a `manifest`. The CLI's `--force` help now covers files tracked by `--manifest` too.
- Updated dependencies [5d33e46]
- Updated dependencies [2da2f30]
- Updated dependencies [61f7f7d]
- Updated dependencies [b250760]
- Updated dependencies [d3786ed]
- Updated dependencies [d3462ff]
  - juniper@2.8.2
  - juniper-validator@0.6.2
  - parse-cwd@2.1.3
  - populate-files@2.0.0

## 1.1.6

### Patch Changes

- 9c82c6d: Rewrite the README (and WHY file, where there is one) to introduce the problem before the package, in plainer prose.
- Updated dependencies [9e82d20]
- Updated dependencies [9c82c6d]
  - default-import@3.1.2
  - entry-script@4.2.2
  - juniper@2.8.1
  - juniper-validator@0.6.1
  - parse-cwd@2.1.2
  - populate-files@1.2.4
  - unknown-error@0.2.2

## 1.1.5

### Patch Changes

- Updated dependencies [8461cca]
- Updated dependencies [8461cca]
- Updated dependencies [8461cca]
  - juniper@2.7.0
  - juniper-validator@0.6.0
  - unknown-error@0.2.0
  - default-import@3.1.0
  - entry-script@4.2.0
  - parse-cwd@2.1.0
  - populate-files@1.2.1

## 1.1.4

### Patch Changes

- 9c4f7fb: Build the CLI directly with yargs, removing the `haywire` and `haywire-launcher` dependencies. Its commands and options are unchanged.
- Updated dependencies [79049ed]
- Updated dependencies [8985da9]
- Updated dependencies [9662f1f]
- Updated dependencies [09afd62]
- Updated dependencies [add6a12]
  - juniper@2.6.0
  - juniper-validator@0.5.2

## 1.1.3

### Patch Changes

- 1796f85: Docs name `PopulateFilesCheckError` as the error of a failed check.
- a1722e4: Document that the config module must be compiled JavaScript, the errors it throws, and the `--check` alias and `cwd` default in the README.
- 7e4c3b2: `homepage` points at the package's docs site page, which the README links too.
- Updated dependencies [dc1bbaa]
- Updated dependencies [4c6cc67]
- Updated dependencies [d940d01]
- Updated dependencies [bfbffcf]
- Updated dependencies [7e4c3b2]
- Updated dependencies [1fab8f0]
- Updated dependencies [d1827b1]
- Updated dependencies [3bb3727]
- Updated dependencies [d8baa7e]
- Updated dependencies [07bbb23]
- Updated dependencies [2939d32]
- Updated dependencies [bdde13d]
- Updated dependencies [6f2cb13]
- Updated dependencies [a3be118]
- Updated dependencies [772efd5]
  - entry-script@4.1.2
  - haywire@2.0.4
  - parse-cwd@2.0.3
  - juniper@2.5.0
  - juniper-validator@0.5.1
  - haywire-launcher@1.1.1
  - populate-files@1.2.0
  - unknown-error@0.1.1
  - default-import@3.0.2

## 1.1.2

### Patch Changes

- 2fb6378: An invalid config module's error lists each problem (e.g. `- filePath: must have required property 'filePath'`), and `manifestInputs` is validated as an object of strings.
- Updated dependencies [c610446]
- Updated dependencies [bec61e6]
- Updated dependencies [957ab53]
- Updated dependencies [107dea6]
- Updated dependencies [995c22e]
- Updated dependencies [4cbf98a]
- Updated dependencies [d0f37c4]
- Updated dependencies [9b900a2]
- Updated dependencies [acb9ae5]
- Updated dependencies [23a254b]
- Updated dependencies [a0d3c5e]
- Updated dependencies [c7c3599]
- Updated dependencies [b373765]
- Updated dependencies [27e43a1]
- Updated dependencies [052a681]
- Updated dependencies [837ee0a]
- Updated dependencies [99aae1e]
- Updated dependencies [975c05d]
  - entry-script@4.1.1
  - haywire@2.0.2
  - haywire-launcher@1.1.0
  - juniper@2.4.1
  - juniper-validator@0.5.0
  - populate-files@1.1.2

## 1.1.1

### Patch Changes

- Updated dependencies [5ab7f8a]
- Updated dependencies [b40f828]
- Updated dependencies [f4e6b21]
- Updated dependencies [3b797de]
- Updated dependencies [4598bf8]
- Updated dependencies [b56e9c4]
- Updated dependencies [c95506c]
- Updated dependencies [73bfe20]
  - haywire-launcher@1.0.3
  - haywire@2.0.1
  - juniper@2.4.0
  - juniper-validator@0.4.0
  - populate-files@1.1.1

## 1.1.0

### Minor Changes

- 50bf351: Add a `manifest` option (`--manifest`): a run records every generated file in a `generated-signature` manifest, so edits to any file type (including JSON) are detected and not overwritten without `force`, and `clean` only removes files the manifest lists. Files can record `manifestInputs`. With `check` and `clean`, out-of-date and stale files are now reported in one error.
- 10f37ef: Add opt-in `signed: true` per file: content is signed with `generated-signature`, manual sections are kept when regenerating, and files that were edited outside manual sections (or never signed) are not overwritten unless `force` (`--force`) is set. `options` is now optional in the `PopulateFile`/`PopulateFiles` types, matching the docs.

### Patch Changes

- Updated dependencies [50bf351]
- Updated dependencies [10f37ef]
  - populate-files@1.1.0

## 1.0.3

### Patch Changes

- 2b8de27: Recognize a missing JS file by its `ERR_MODULE_NOT_FOUND` code (with [`unknown-error`](https://www.npmjs.com/package/unknown-error)'s `hasCode`) instead of searching the error's text, which also matched any other error that mentioned it, and could throw on a thrown value whose `toString` throws.
- Updated dependencies [23a101a]
- Updated dependencies [e0f1654]
- Updated dependencies [2f23848]
- Updated dependencies [ab93f0e]
- Updated dependencies [753e513]
- Updated dependencies [0461679]
- Updated dependencies [981857a]
- Updated dependencies [20d431b]
- Updated dependencies [3268880]
- Updated dependencies [54037a8]
- Updated dependencies [2851c68]
- Updated dependencies [10e4fe6]
- Updated dependencies [f6c298e]
  - haywire@2.0.0
  - juniper@2.2.1
  - juniper-validator@0.3.0
  - populate-files@1.0.2
  - unknown-error@0.1.0
  - haywire-launcher@1.0.2

## 1.0.2

### Patch Changes

- d9a436d: The CLI collects its commands from a haywire list instead of registering each by hand. No change to commands or options.
- a42e135: The "JS file not found" error has the original import error as its `cause`.
- Updated dependencies [6fc113c]
- Updated dependencies [9469c47]
- Updated dependencies [ec5c0e6]
- Updated dependencies [04f66c2]
- Updated dependencies [1957cf8]
- Updated dependencies [d46a4d2]
- Updated dependencies [9562c45]
- Updated dependencies [d253201]
  - entry-script@4.1.0
  - haywire@1.1.1
  - juniper@2.2.0
  - juniper-validator@0.2.1
  - parse-cwd@2.0.2

## 1.0.1

### Patch Changes

- 15f5262: Fix README links that were broken on npm: relative links (such as WHY files and sibling packages) are now absolute, table-of-contents anchors match their headings, LICENSE badges point at the right path, and `repository` now names the package's directory in the monorepo.
- Updated dependencies [154d9b2]
- Updated dependencies [f8f3040]
- Updated dependencies [6e1b3d8]
- Updated dependencies [8d4d541]
- Updated dependencies [154d9b2]
- Updated dependencies [15f5262]
- Updated dependencies [ac478a2]
  - juniper@2.1.0
  - juniper-validator@0.2.0
  - populate-files@1.0.1
  - default-import@3.0.1
  - entry-script@4.0.1
  - parse-cwd@2.0.1

## 1.0.0

### Major Changes

- eaae490: Increase node engine requirement

### Minor Changes

- ca44cd6: Add `clean` option which checks that entire directory is in sync
- a20b8a6: Add `target dir` option that writes output file paths with respect to directory

### Patch Changes

- d489ee1: Update dependencies: globby to 16.1.1, ci-info to 4.4.0, @swc/helpers to 0.5.19
- d327056: Swap internal validations to use juniper-validator
- fe61321: Remove `haywire` (and `haywire-launcher`) dependency in favor of direct imports
- 2ae16b8: Update READMEs to be more agent friendly
- 6a6633f: Update dependencies: @swc/helpers@0.5.23, @types/sinon@21.0.1, ajv@8.20.0, fast-equals@6.0.4, globby@16.2.4, mocha@11.8.0, prettier@3.9.9, sinon@21.1.2, uint8array-extras@1.6.0, yargs@18.2.0
- Updated dependencies [d489ee1]
- Updated dependencies [d327056]
- Updated dependencies [ca44cd6]
- Updated dependencies [48e4571]
- Updated dependencies [a20b8a6]
- Updated dependencies [fe61321]
- Updated dependencies [eaae490]
- Updated dependencies [2ae16b8]
- Updated dependencies [935f6ae]
- Updated dependencies [6a6633f]
  - populate-files@1.0.0
  - juniper-validator@0.1.0
  - default-import@3.0.0
  - entry-script@4.0.0
  - parse-cwd@2.0.0
  - juniper@2.0.0

## 0.1.2

### Patch Changes

- e59da43: Remove references to archived packages
- f51f869: Import Ajv2020 directly instead of parsing default export
- 9694f33: Bump dependencies
- Updated dependencies [2dfcf0d]
- Updated dependencies [e59da43]
- Updated dependencies [f51f869]
- Updated dependencies [9694f33]
  - haywire-launcher@0.1.11
  - default-import@2.0.8
  - entry-script@3.0.9
  - haywire@0.1.8
  - populate-files@0.2.4
  - juniper@1.2.5
  - parse-cwd@1.1.2

## 0.1.1

### Patch Changes

- 282a5b7: Bump license version
- 75d9ae4: Migrate to using per-package eslint CLI instead of Nx plugin
- Updated dependencies [282a5b7]
- Updated dependencies [75d9ae4]
  - populate-files@0.2.3
  - haywire-launcher@0.1.10
  - default-import@2.0.7
  - entry-script@3.0.8
  - parse-cwd@1.1.1
  - haywire@0.1.7
  - juniper@1.2.4

## 0.1.0

### Minor Changes

- bc9c9e1: Add CLI version

### Patch Changes

- e5209ca: Refactor to use DI, add tests
- 93cdd8a: Use local version of dependency
- 18cfe17: Add dev dependency on pnpm-dedicated-lockfile
- 2e2c63f: Update dependencies
- efd163f: Remove local files from publishing
- 7f6d058: Fix command builder type to not require this
- 37b2ec5: Move from nx-tsc to swc + tsc CLI
- 4c71310: Use native import to load package.json
- 36d1c12: Bump dependencies
- Updated dependencies [066d66b]
- Updated dependencies [51d0c08]
- Updated dependencies [32f4953]
- Updated dependencies [18cfe17]
- Updated dependencies [e3697e0]
- Updated dependencies [2c49726]
- Updated dependencies [0ff2dac]
- Updated dependencies [687a26a]
- Updated dependencies [761204f]
- Updated dependencies [5705fa7]
- Updated dependencies [efd163f]
- Updated dependencies [37b2ec5]
- Updated dependencies [36d1c12]
  - juniper@1.2.3
  - populate-files@0.2.2
  - haywire-launcher@0.1.9
  - default-import@2.0.5
  - entry-script@3.0.7
  - parse-cwd@1.1.0
  - haywire@0.1.6

## 0.0.11

### Patch Changes

- e718f38: Update dependencies
- Updated dependencies [e718f38]
  - populate-files@0.1.2
  - default-import@2.0.4

## 0.0.10

### Patch Changes

- default-import@2.0.3
- populate-files@0.1.1

## 0.0.9

### Patch Changes

- bcd9e61: Bump dependencies
- Updated dependencies [4e564e5]
- Updated dependencies [374c2ec]
- Updated dependencies [bcd9e61]
- Updated dependencies [1387a8c]
  - populate-files@0.1.0
  - default-import@2.0.3

## 0.0.8

### Patch Changes

- 3b3f77f: Bump dependencies
- 3285cb6: Bump biome version
- 9b58c82: Bump typescript version
- 41a9b84: Remove unused nyc dependency
- Updated dependencies [3b3f77f]
- Updated dependencies [3285cb6]
- Updated dependencies [9b58c82]
- Updated dependencies [41a9b84]
  - populate-files@0.0.6
  - default-import@2.0.2

## 0.0.7

### Patch Changes

- 1de1659: Omit CHANGELOG from publish
- 725510a: Include npmignore ignore file
- Updated dependencies [1de1659]
- Updated dependencies [725510a]
  - populate-files@0.0.5
  - default-import@2.0.1

## 0.0.6

### Patch Changes

- Updated dependencies [2bef161]
  - default-import@2.0.0

## 0.0.5

### Patch Changes

- Updated dependencies [c5b98b0]
  - default-import@1.1.7

## 0.0.4

### Patch Changes

- populate-files@0.0.4
- default-import@1.1.6

## 0.0.3

### Patch Changes

- 31f81fa: Internal dependency updates
- 86a26b1: Add README
- 3e7ee18: Dependency bumps
- f6a4729: Update year in LICENSE
- 9c786d0: Update dependencies
- 329146b: Add README
- Updated dependencies [31f81fa]
- Updated dependencies [85c052c]
- Updated dependencies [86a26b1]
- Updated dependencies [3e7ee18]
- Updated dependencies [f6a4729]
- Updated dependencies [9c786d0]
  - populate-files@0.0.3
  - default-import@1.1.6
