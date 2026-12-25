# barrelify

## 3.0.1

### Patch Changes

- d9d2b17: Update dependencies: `ignore@7.0.18`, `fast-equals@6.4.4` (each where the package uses it)

## 3.0.0

### Major Changes

- 3f12435: Barrel files are only written with the new `--write` flag. A command without it used to write on your machine. It now writes nothing there, and fails if a barrel is out of date, with a message that ends with how to write it. Add `--write`:
  
  ```sh
  barrelify --write
  ```
  
  Checking used to be the default in CI and writing anywhere else, so the same command did different things on different machines. It now checks everywhere. In CI, a command without a flag still checks, and `--no-check` and `--no-ci` still write. The exception is `--dry-run` without `--check`, which used to check in CI and now prints what would change and passes. Add `--check` if CI relied on it.
  
  For one command that writes on your machine and checks in CI, end it with `$(test -n "$CI" || echo --write)` in a POSIX shell. Or pass the new `--unsafe-check-in-ci`, which brings back the old default. It fails together with `--write`, `--check` or `--ci`, and so do `--write` and `--check` together.
  
  `barrelify()` checks by default too. It used to write wherever it ran, and now rejects with the new `BarrelifyCheckError`, whose `files` are the barrels that are out of date. Pass `check: false` to write them. A call with `dryRun: true` works as before.
- 4b1e61e: A barrel with a line that barrelify doesn't write itself, such as `export const version = 1;`, `export { default as Foo } from './foo.js';` or a comment, fails and names each file and line. It used to be erased when the barrel was written. Move the line to another file in the directory, which the barrel then exports, or remove the marker to maintain the file by hand. An export of a file that is gone is still just removed.
  
  `export type * from "./foo.js"`, with double quotes or without a semicolon, now stays type-only. It used to become `export *`.
- abacee9: A marker that has no effect fails, naming the file and line: one that isn't the first line of its file, or is written another way, such as `//AUTO-BARREL`. The file used to be left as it was. Correct the marker, or remove it if the file isn't a barrel.
  
  Finding no barrel at all fails too, with a `BarrelifyNoBarrelsError`. It used to pass, whatever the reason. For a script that runs barrelify in every package, with or without barrels, pass `--unsafe-allow-none` (`unsafeAllowNone: true`).
- 98bd6ab: The command is only named `barrelify`. `barrel` is gone, both as a command of its own and in `barrelify barrel`. On npm, `barrel` is somebody else's package, and `npx barrel` downloads that one where barrelify isn't installed. Use `barrelify` in scripts and with `npx`.

### Patch Changes

- 672457c: A command given `--cwd` twice fails, instead of ignoring both and running in the current directory, where barrelify could rewrite every barrel. `parseCwd` took the array it got for an options object without a `cwd`, and now rejects with a `TypeError`.
  
  `barrelify` and `load-populate-files` also print a `--cwd` that doesn't exist without a stack trace.
- Updated dependencies [a1e91bd]
- Updated dependencies [80994fe]
- Updated dependencies [672457c]
- Updated dependencies [0af602e]
- Updated dependencies [cd567d3]
  - populate-files@3.0.0
  - parse-cwd@2.1.7

## 2.4.3

### Patch Changes

- 53d7cb8: An index file whose first line only starts with the marker, like `// AUTO-BARREL Subdirectories` or `// AUTO-BARREL: all`, fails, naming the file, before any barrel is written. It used to be rewritten as a plain `// AUTO-BARREL`, which dropped the subdirectories. If you have text after the marker, move it or remove it, as the first run would have done. Spaces after the marker, and a byte order mark before it, are accepted.
  
  - Declaration files for other file types (`app.d.css.ts`) aren't exported, and a quote in a file name is escaped. Both gave barrels that failed to load.
  - `.gitignore` rules match case exactly, as in Git on Linux. `Build/` also ignored `build/`.
  - Links to directories aren't searched for index files. A barrel outside `cwd` was rewritten through one.
- Updated dependencies [90c7975]
- Updated dependencies [0df48a1]
- Updated dependencies [7544026]
- Updated dependencies [ddcc6e2]
- Updated dependencies [4a93d79]
- Updated dependencies [cc01ec2]
- Updated dependencies [32886fc]
- Updated dependencies [32886fc]
- Updated dependencies [8811a78]
- Updated dependencies [611118b]
- Updated dependencies [725e28b]
- Updated dependencies [611118b]
- Updated dependencies [725e28b]
  - populate-files@2.1.4
  - unknown-error@0.3.0
  - parse-cwd@2.1.6
  - entry-script@4.4.0

## 2.4.2

### Patch Changes

- 492312f: Update dependencies: ci-info@4.5.0, fast-equals@6.4.3, ignore@7.0.17, semver@7.8.6, yargs@18.2.1
- Updated dependencies [492312f]
  - populate-files@2.1.3

## 2.4.1

### Patch Changes

- 10fbcc1: The README typed `barrelify`'s options as `BarrelifyOptions`, which isn't exported, so it now says to type them with `Parameters<typeof barrelify>[0]`. It also states the Node.js version it requires (24 or later).
- 576d40c: Type-check the README's examples against the package's types.
- 46bec35: `package.json` `types` names the declaration file (`.d.ts`), rather than the JavaScript file beside it. TypeScript resolved both to the same declarations, so nothing changes for consumers.
- Updated dependencies [5093e4b]
- Updated dependencies [807b5f9]
- Updated dependencies [957e121]
- Updated dependencies [4eacba9]
- Updated dependencies [5710406]
- Updated dependencies [103161c]
- Updated dependencies [374867b]
- Updated dependencies [46bec35]
  - entry-script@4.3.1
  - parse-cwd@2.1.5
  - populate-files@2.1.1
  - unknown-error@0.2.5

## 2.4.0

### Minor Changes

- 4de8746: - Add `exclude` (`--exclude`): globs, relative to `cwd`, of files to leave out of barrels, such as `'**/*.test.tsx'`. A matched subdirectory index file leaves that subdirectory out of a `subdirectories` barrel. `ignore` is unchanged.

### Patch Changes

- 4de8746: - A failed `--ci` check prints `Barrel files are out of date. Run barrel without --ci to update them` without a stack trace, and exits with code 1.
- Updated dependencies [4de8746]
- Updated dependencies [4de8746]
- Updated dependencies [4de8746]
- Updated dependencies [4de8746]
  - entry-script@4.3.0
  - parse-cwd@2.1.4
  - populate-files@2.1.0
  - unknown-error@0.2.4

## 2.3.1

### Patch Changes

- 84474e5: Describe the package in plain words.
- Updated dependencies [754dbcc]
  - unknown-error@0.2.3

## 2.3.0

### Minor Changes

- ea09c61: The CLI accepts `--check` as an alias of `--ci`, as xenever, load-populate-files and nx-lifecycle do.

### Patch Changes

- 510b86e: Sort barrel exports and the list of changed barrels by UTF-16 code unit (`Zeta.js` before `alpha.js`, `a-b.js` before `a_b.js`). Exports were sorted by English collation, which depends on the ICU data Node ships with, and the changed barrels came back in the order the filesystem listed them. Both are now the same on every machine. A barrel whose names sort differently under the two orders is rewritten on the next run.
- Updated dependencies [61f7f7d]
- Updated dependencies [b250760]
- Updated dependencies [d3786ed]
- Updated dependencies [d3462ff]
  - parse-cwd@2.1.3
  - populate-files@2.0.0

## 2.2.6

### Patch Changes

- 9c82c6d: Rewrite the README (and WHY file, where there is one) to introduce the problem before the package, in plainer prose.
- Updated dependencies [9e82d20]
- Updated dependencies [9c82c6d]
  - entry-script@4.2.2
  - parse-cwd@2.1.2
  - populate-files@1.2.4
  - unknown-error@0.2.2

## 2.2.5

### Patch Changes

- Updated dependencies [8461cca]
- Updated dependencies [8461cca]
  - unknown-error@0.2.0
  - entry-script@4.2.0
  - parse-cwd@2.1.0
  - populate-files@1.2.1

## 2.2.4

### Patch Changes

- 8772416: Build the CLI directly with yargs, removing the `haywire` and `haywire-launcher` dependencies. Its commands and options are unchanged.

## 2.2.3

### Patch Changes

- 5dd2604: Update dependencies: ignore@7.0.14, @tanstack/react-query@5.104.5

## 2.2.2

### Patch Changes

- 3f0d7af: `barrelify()` accepts a `readonly` `ignore` array, and options set to `undefined` (for `exactOptionalPropertyTypes`).
- 7e4c3b2: `homepage` points at the package's docs site page, which the README links too.
- 6d67b85: Document which files each barrel extension exports, relative `ignore` globs, the `Directory not found` rejection and that `ignore` must be a mutable array in the README and JSDoc.
- 24ce53b: Update dependencies: ignore@7.0.12, fast-equals@6.2.1
- Updated dependencies [dc1bbaa]
- Updated dependencies [4c6cc67]
- Updated dependencies [d940d01]
- Updated dependencies [bfbffcf]
- Updated dependencies [7e4c3b2]
- Updated dependencies [d8baa7e]
- Updated dependencies [2939d32]
- Updated dependencies [bdde13d]
- Updated dependencies [6f2cb13]
- Updated dependencies [772efd5]
  - entry-script@4.1.2
  - haywire@2.0.4
  - parse-cwd@2.0.3
  - haywire-launcher@1.1.1
  - populate-files@1.2.0
  - unknown-error@0.1.1

## 2.2.1

### Patch Changes

- 768f900: `--ci` now fails with "Barrel files are out of date. Run barrel without --ci to update them", instead of "Files are not built".
- Updated dependencies [c610446]
- Updated dependencies [bec61e6]
- Updated dependencies [957ab53]
- Updated dependencies [107dea6]
- Updated dependencies [995c22e]
- Updated dependencies [4cbf98a]
- Updated dependencies [975c05d]
  - entry-script@4.1.1
  - haywire@2.0.2
  - haywire-launcher@1.1.0
  - populate-files@1.1.2

## 2.2.0

### Minor Changes

- bd48342: A barrel marked `// AUTO-BARREL subdirectories` also re-exports each subdirectory that has its own index file, as `export * from './sub/index.js';`.

### Patch Changes

- Updated dependencies [5ab7f8a]
- Updated dependencies [b40f828]
- Updated dependencies [73bfe20]
  - haywire-launcher@1.0.3
  - haywire@2.0.1
  - populate-files@1.1.1

## 2.1.2

### Patch Changes

- 8029081: Find files with `tinyglobby` and apply `.gitignore` rules itself, instead of with `globby`, whose `micromatch` dependency pulls in `braces` (vulnerable to a stack-exhaustion denial of service, with no fix released). `.gitignore` files are read once per run instead of once per barrel file. Outside a Git repository, a `.gitignore` in the searched directory now also applies to the siblings of barrel files in its subdirectories.
- abeca1a: Detect a missing `.gitignore` with [`unknown-error`](https://www.npmjs.com/package/unknown-error)'s `hasCode`, replacing a hand-written check.
- Updated dependencies [23a101a]
- Updated dependencies [981857a]
- Updated dependencies [20d431b]
- Updated dependencies [3268880]
- Updated dependencies [54037a8]
- Updated dependencies [2851c68]
- Updated dependencies [10e4fe6]
- Updated dependencies [f6c298e]
  - haywire@2.0.0
  - populate-files@1.0.2
  - unknown-error@0.1.0
  - haywire-launcher@1.0.2

## 2.1.1

### Patch Changes

- ea651e2: The CLI collects its commands from a haywire list instead of registering each by hand. No change to commands or options.
- 5fee97f: Fix the README: `barrelify()` resolves to the paths of the changed barrel files, `cwd` also takes a `URL`, `--ci` is on by default in CI, and exports are sorted by file name.
- Updated dependencies [6fc113c]
- Updated dependencies [9469c47]
- Updated dependencies [ec5c0e6]
- Updated dependencies [04f66c2]
- Updated dependencies [d253201]
  - entry-script@4.1.0
  - haywire@1.1.1
  - parse-cwd@2.0.2

## 2.1.0

### Minor Changes

- 2e241de: Re-export `.tsx` files (as `./Component.js`) and manage `index.tsx` barrels. Declaration files (`.d.ts`) are no longer re-exported, which produced unresolvable `./foo.d.js` imports.

### Patch Changes

- 15f5262: Fix README links that were broken on npm: relative links (such as WHY files and sibling packages) are now absolute, table-of-contents anchors match their headings, LICENSE badges point at the right path, and `repository` now names the package's directory in the monorepo.
- ac478a2: Make the package easier to find and evaluate: a clearer npm description and keywords, and a README that opens with highlights and how it compares to alternatives.
- Updated dependencies [15f5262]
  - populate-files@1.0.1
  - entry-script@4.0.1
  - parse-cwd@2.0.1

## 2.0.0

### Major Changes

- eaae490: Increase node engine requirement

### Patch Changes

- d2e1a50: Remove `haywire` (and `haywire-launcher`, `juniper`, `juniper-validator`) dependencies in favor of direct imports
- 2ee7a01: Use Node's `findPackageJSON` to determine module type instead of `find-import`. A malformed nearest `package.json` now errors rather than silently falling back to a parent `package.json`
- d489ee1: Update dependencies: globby to 16.1.1, ci-info to 4.4.0, @swc/helpers to 0.5.19
- d327056: Swap internal validations to use juniper-validator
- 2ae16b8: Update READMEs to be more agent friendly
- 6a6633f: Update dependencies: @swc/helpers@0.5.23, @types/sinon@21.0.1, ajv@8.20.0, fast-equals@6.0.4, globby@16.2.4, mocha@11.8.0, prettier@3.9.9, sinon@21.1.2, uint8array-extras@1.6.0, yargs@18.2.0
- Updated dependencies [d489ee1]
- Updated dependencies [ca44cd6]
- Updated dependencies [a20b8a6]
- Updated dependencies [fe61321]
- Updated dependencies [eaae490]
- Updated dependencies [2ae16b8]
- Updated dependencies [6a6633f]
  - populate-files@1.0.0
  - entry-script@4.0.0
  - parse-cwd@2.0.0

## 1.3.3

### Patch Changes

- f51f869: Import Ajv2020 directly instead of parsing default export
- 9694f33: Bump dependencies
- Updated dependencies [2dfcf0d]
- Updated dependencies [f51f869]
- Updated dependencies [9694f33]
  - haywire-launcher@0.1.11
  - entry-script@3.0.9
  - haywire@0.1.8
  - juniper@1.2.5
  - find-import@1.0.14
  - parse-cwd@1.1.2

## 1.3.2

### Patch Changes

- 282a5b7: Bump license version
- 75d9ae4: Migrate to using per-package eslint CLI instead of Nx plugin
- Updated dependencies [282a5b7]
- Updated dependencies [75d9ae4]
  - haywire-launcher@0.1.10
  - default-import@2.0.7
  - entry-script@3.0.8
  - find-import@1.0.13
  - parse-cwd@1.1.1
  - haywire@0.1.7
  - juniper@1.2.4

## 1.3.0

### Minor Changes

- 3aa19b1: Use populate-files instead of managing check manually

### Patch Changes

- 18cfe17: Add dev dependency on pnpm-dedicated-lockfile
- 88efb22: Update type detection for barrelify
- 8bdcb2e: Pre-bind property internally
- 4a7f64e: Load ParseCwd type directly from source
- efd163f: Remove local files from publishing
- 7f6d058: Fix command builder type to not require this
- 37b2ec5: Move from nx-tsc to swc + tsc CLI
- 5dabcd6: Load package.json directly
- 84be94c: Fix CI enforcement
- 4c71310: Use native import to load package.json
- 36d1c12: Bump dependencies
- 1b92daa: Throw error instead of setting exit code and log
- Updated dependencies [066d66b]
- Updated dependencies [32f4953]
- Updated dependencies [18cfe17]
- Updated dependencies [0ff2dac]
- Updated dependencies [687a26a]
- Updated dependencies [efd163f]
- Updated dependencies [37b2ec5]
- Updated dependencies [36d1c12]
  - juniper@1.2.3
  - haywire-launcher@0.1.9
  - default-import@2.0.5
  - entry-script@3.0.7
  - find-import@1.0.12
  - parse-cwd@1.1.0
  - haywire@0.1.6

## 1.2.3

### Patch Changes

- e718f38: Update dependencies
- d020dd1: Remove rogue console.log, fix test for ci
- Updated dependencies [e718f38]
- Updated dependencies [a7248af]
  - haywire-launcher@0.1.8
  - default-import@2.0.4
  - entry-script@3.0.6
  - find-import@1.0.11
  - parse-cwd@1.0.13
  - haywire@0.1.5
  - juniper@1.2.2

## 1.2.2

### Patch Changes

- c252212: Use haywire DI instead of named-patch
- Updated dependencies [98dba6a]
  - haywire-launcher@0.1.7
  - juniper@1.2.1
  - default-import@2.0.3
  - entry-script@3.0.5
  - find-import@1.0.10
  - parse-cwd@1.0.12
  - haywire@0.1.4

## 1.2.1

### Patch Changes

- 2267d42: Ignored parameters should start with \_
- bcd9e61: Bump dependencies
- 1387a8c: Bump sonarjs eslint and fix/ignore issues
- Updated dependencies [19d5289]
- Updated dependencies [bcd9e61]
- Updated dependencies [1387a8c]
  - named-patch@1.0.12
  - default-import@2.0.3
  - entry-script@3.0.5
  - find-import@1.0.10
  - parse-cwd@1.0.12

## 1.2.0

### Minor Changes

- 7d6f471: Add support for type-only exports to barrels

### Patch Changes

- 3b3f77f: Bump dependencies
- 3285cb6: Bump biome version
- 9b58c82: Bump typescript version
- Updated dependencies [3b3f77f]
- Updated dependencies [3285cb6]
- Updated dependencies [9b58c82]
- Updated dependencies [41a9b84]
- Updated dependencies [ff72123]
  - default-import@2.0.2
  - entry-script@3.0.4
  - find-import@1.0.9
  - named-patch@1.0.11
  - parse-cwd@1.0.11

## 1.1.12

### Patch Changes

- 1de1659: Omit CHANGELOG from publish
- 725510a: Include npmignore ignore file
- Updated dependencies [1de1659]
- Updated dependencies [725510a]
  - default-import@2.0.1
  - entry-script@3.0.3
  - find-import@1.0.8
  - named-patch@1.0.10
  - parse-cwd@1.0.10

## 1.1.11

### Patch Changes

- Updated dependencies [2bef161]
  - default-import@2.0.0
  - entry-script@3.0.2

## 1.1.10

### Patch Changes

- Updated dependencies [c5b98b0]
  - default-import@1.1.7
  - entry-script@3.0.1

## 1.1.9

### Patch Changes

- 63ba4c6: Replace yargs parsing with EntryScript
- 31f81fa: Internal dependency updates
- 6c29730: Update usage of entry-script internally
- 7d3484f: Make sinon-typed-stub a dev dependency
- 3e7ee18: Dependency bumps
- f6a4729: Update year in LICENSE
- 9c786d0: Update dependencies
- Updated dependencies [f9e63fa]
- Updated dependencies [4cbcb04]
- Updated dependencies [6467d6f]
- Updated dependencies [31f81fa]
- Updated dependencies [3e7ee18]
- Updated dependencies [f6a4729]
- Updated dependencies [9c786d0]
- Updated dependencies [5984ed5]
  - entry-script@3.0.0
  - default-import@1.1.6
  - find-import@1.0.7
  - named-patch@1.0.9
  - parse-cwd@1.0.9
