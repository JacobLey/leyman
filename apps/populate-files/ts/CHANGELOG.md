# populate-files

## 3.1.0

### Minor Changes

- df6a09a: A signed file with merge conflicts is generated again, without `force`, if both sides are signed. Its manual sections are kept, unless one differs between the sides: that fails with a `PopulateFilesOwnershipError` of the new reason `'conflicted-section'`, and writes nothing. Before, it was refused as malformed.
- 52ded8d: A manifest with merge conflicts, and the unsigned files it lists, are generated again without `force`. An unsigned file that both sides list with different hashes is overwritten. Any other must still match its hash. `populateFile` keeps the entries of other files, and one that both sides don't list the same is recorded as out of date, to be generated next. Before, a manifest with conflicts was refused as invalid.

### Patch Changes

- 7b35b27: When several files can't be overwritten, `populateFiles` fails for the first one in the order given. It could be any of them, depending on which was read first.
- Updated dependencies [f8f567d]
- Updated dependencies [f8f567d]
- Updated dependencies [ed903da]
  - generated-signature@0.5.0

## 3.0.0

### Major Changes

- 80994fe: `populateFile` with `clean` (or `unsafeCleanUnlisted`), and `manifestInputs` without a `manifest`, reject with a `TypeError`. Both were ignored, so stale files stayed and inputs weren't recorded, without a sign of it. Leave the option out, or use `populateFiles` to clean and pass `manifest` to record the inputs.
- 0af602e: Object content that JSON would lose part of rejects with a `TypeError`, which names the file and where the value is, such as `content.servers[1].port`. It used to be written without it: a `Map`, `Set`, `Blob` or promise as `{}`, and `NaN` or an `undefined` item of an array as `null`. Content that was `undefined` was written as the text `undefined`.
  
  Functions, symbols, errors, typed arrays, and other instances of a class with no properties of their own are refused too. Instances with fields, anything with `toJSON` (such as a `Date`), objects without a prototype and properties that are `undefined` are written as before.
  
  Convert the value to what the file should hold. To write what `JSON.stringify` makes of it regardless, pass its result as the content.
- cd567d3: Files are only written with `check: false`. A script that calls `populateFile()` or `populateFiles()` without `check` used to write on your machine. It now fails there with a `PopulateFilesCheckError` if a file is out of date, and the message says how to write it.
  
  `check` used to default to whether the script runs in CI, so the same call wrote files on one machine and threw on another. It is now on everywhere. For a script that writes on your machine and checks in CI, say so with `isCI` from `ci-info`:
  
  ```ts
  await populateFiles(files, { check: isCI });
  ```
  
  Or pass the new `unsafeCheckInCi: true`, which brings back the old default. Passing it together with `check` rejects with a `TypeError`.
  
  In CI, a call without `check` still checks, and `check: false` still writes. The exception is `dryRun: true` without `check`, which used to check in CI and now only returns what would be written. Add `check: true` if CI relied on it.

### Patch Changes

- a1e91bd: A signed file with bytes that aren't UTF-8 in a manual section, such as text saved as Latin-1, is refused with a `PopulateFilesOwnershipError` (reason `malformed`). Regenerating it used to replace each of those bytes with `U+FFFD`. Save the file as UTF-8 to keep the section. `force` overwrites it, and drops what the section held.
- Updated dependencies [672457c]
  - parse-cwd@2.1.7

## 2.1.4

### Patch Changes

- 90c7975: A file that only has `\r\n` line breaks where the content has `\n` is up to date, so a check passes in a Windows checkout with `core.autocrlf`, and signed files and the manifest aren't rewritten there on every run. Content that has `\r\n` itself, and content given as bytes, must still match exactly.
  
  A failed check of a file with long lines, like minified JSON, shows the part of the line that differs. It used to show the first 60 characters of both, even when they were the same.
- 7544026: `.mdx` files are signed with an MDX comment (`{/* */}`), as MDX fails to compile with the HTML comment it got before. Files already signed still verify, and get the new comment when they are next generated.
  
  `.env` and names that start with `.env.` (like `.env.local`) are signed with `#`. So are `.dockerfile`, `.gql`, `.graphql`, `.hcl`, `.mk`, `.pyi`, `.tf` and `.tfvars` files, and `.dockerignore`, `.editorconfig`, `.prettierignore`, `CODEOWNERS` and `Containerfile`. `.dart` and `.proto` files are signed with `//`, and `.astro` and `.svelte` files with `<!-- -->`.
  
  The signature line goes after a Dockerfile's `# syntax=`, `# escape=` and `# check=` directives and a CSS `@charset`, which only work at the start of a file, and after a byte order mark.
  
  A byte order mark at the start isn't part of the hash. ESLint drops it when it reads a file, so its rule reported a signed file that has one as edited.
- ddcc6e2: Files are replaced rather than written over. New content goes to a temporary file beside each file, which is then renamed into place, so a full disk or a file that can't be written leaves every file as it was, a killed process can't leave half of one, and a program reading a file never sees part of its new content. A file keeps its mode, and a symbolic link stays a link.
  
  The manifest is written after every other file. When one file failed, the manifest used to list its new content anyway, and the next run refused the file as edited.
- cc01ec2: `clean` fails with a `GeneratedSignatureManifestError` that names the entry, removing nothing, when the manifest lists a file to remove that is outside of both its own directory and `targetDir`, by its path or through a link. `force` doesn't get past it. It removed any file the manifest named, so a bad merge or a pull request could have a run delete a file anywhere. If an earlier run wrote the file, to a sibling folder for example, remove it and its entry by hand.
- 32886fc: A file at the path of the `manifest` rejects with a `TypeError`, like a file listed twice. Both were written to it. format-file is only loaded for object content and manifests, so calls that write text start faster.
- 32886fc: `formatText` takes a `fileName`, for text that is formatted by its whole name rather than its extension. Biome writes every array in a `package.json` on several lines, so `{ fileName: 'package.json' }` gives what `biome format package.json` does.
  
  populate-files uses it for object content, so a generated `package.json` passes the project's own format check. It was formatted like any other JSON file, and then either `biome format` or `check` failed.
- 611118b: The description on npm, and the first line of the README, say what the package does and what for.
- Updated dependencies [0df48a1]
- Updated dependencies [7544026]
- Updated dependencies [4a93d79]
- Updated dependencies [d753bd7]
- Updated dependencies [32886fc]
- Updated dependencies [8811a78]
- Updated dependencies [611118b]
  - unknown-error@0.3.0
  - generated-signature@0.4.0
  - format-file@2.2.0
  - parse-cwd@2.1.6

## 2.1.3

### Patch Changes

- 492312f: Update dependencies: ci-info@4.5.0, fast-equals@6.4.3, ignore@7.0.17, semver@7.8.6, yargs@18.2.1

## 2.1.2

### Patch Changes

- 027d356: Object `content` and the manifest are formatted with the Biome or Prettier config found from the `cwd` option, as `targetDir` and `manifest` are resolved from it, rather than from the process's working directory.
- 6951abc: Document `filePath`, `content` and every option of `PopulateOptions` in their JSDoc, with defaults, as the README does, so an editor shows them: `cwd` is where `targetDir`, `manifest` and the formatter config are found from.

## 2.1.1

### Patch Changes

- 957e121: The README states the Node.js version it requires (24 or later), and that a `PopulateFilesCheckError` file's `difference` is a string, with an example.
- 103161c: Type-check the README's examples against the package's types.
- Updated dependencies [34563a8]
- Updated dependencies [e592faa]
- Updated dependencies [807b5f9]
- Updated dependencies [05047cd]
- Updated dependencies [f9ac922]
- Updated dependencies [5710406]
- Updated dependencies [374867b]
- Updated dependencies [46bec35]
  - format-file@2.1.1
  - generated-signature@0.3.5
  - parse-cwd@2.1.5
  - unknown-error@0.2.5

## 2.1.0

### Minor Changes

- 4de8746: - A `check` failure for a changed file shows the first differing line, as expected and found, e.g. `Reason: content-changed (line 3: expected "  \"b\": 2,", found "  \"b\": 3,")`. `PopulateFilesCheckError`'s `files` carry it as `difference`.
  - Object content is written as JSON indented by 2 spaces with a trailing newline, then formatted with Biome or Prettier if installed. Files written from objects without a formatter change once, and `check` reports them until rewritten.

### Patch Changes

- Updated dependencies [4de8746]
- Updated dependencies [4de8746]
- Updated dependencies [4de8746]
- Updated dependencies [4de8746]
- Updated dependencies [4de8746]
  - format-file@2.1.0
  - generated-signature@0.3.4
  - parse-cwd@2.1.4
  - unknown-error@0.2.4

## 2.0.0

### Major Changes

- b250760: `clean` without a `manifest` now throws a `TypeError` (the CLI's `--clean` without `--manifest` fails), instead of removing every file in `targetDir` that the run didn't write. With the default `targetDir` of `.`, that was the whole project, `.git` and `node_modules` included.
  
  To migrate, add a `manifest`: the first run adopts every file that is already up to date, without `force`, and from then on `clean` only removes files it wrote. Or pass `unsafeCleanUnlisted: true` (`--unsafe-clean-unlisted`) to keep the old behaviour on a directory that holds nothing but generated files. `unsafeCleanUnlisted` without `clean`, or with a `manifest`, also throws a `TypeError`.

### Patch Changes

- d3786ed: Reword the `not-owned` ownership error so it fits both of its causes: `File <path> exists but is not marked as generated (not signed)` for a `signed` file, and `(not listed in the manifest)` for an unsigned file with a `manifest`. The CLI's `--force` help now covers files tracked by `--manifest` too.
- d3462ff: `clean` removes and reports stale files sorted by path (in UTF-16 code unit order), and checks that they are unedited in that order, as the Go implementation does. They came in the order the file system listed them, or the manifest held them, so which edited file was refused first could vary. A manifest listing one file by two paths (like `a.json` and `./a.json`) throws `GeneratedSignatureManifestError`, naming both, rather than using whichever came last.
- Updated dependencies [7951a62]
- Updated dependencies [76a52d7]
- Updated dependencies [ff005f4]
- Updated dependencies [61f7f7d]
  - format-file@2.0.0
  - generated-signature@0.3.3
  - parse-cwd@2.1.3

## 1.2.4

### Patch Changes

- 9c82c6d: Rewrite the README (and WHY file, where there is one) to introduce the problem before the package, in plainer prose.
- Updated dependencies [9e82d20]
- Updated dependencies [9c82c6d]
  - format-file@1.3.2
  - parse-cwd@2.1.2
  - generated-signature@0.3.2
  - unknown-error@0.2.2

## 1.2.3

### Patch Changes

- fe4dff1: `populateFiles` decides every file before writing or removing any, so a refusal (such as an edited file it may not overwrite) leaves every file as it was. It used to write files in parallel, so other files could already be written when one was refused. `populateFile` likewise decides its file and manifest before writing either.
- 23eaeee: The package's repository directory is now `apps/populate-files/ts`, beside the Go implementation and the shared test vectors.
- Updated dependencies [3b36dd0]
  - generated-signature@0.3.1

## 1.2.2

### Patch Changes

- Updated dependencies [ee0b74b]
  - generated-signature@0.3.0

## 1.2.1

### Patch Changes

- Updated dependencies [63ab973]
- Updated dependencies [8461cca]
- Updated dependencies [8461cca]
- Updated dependencies [8461cca]
  - format-file@1.3.0
  - generated-signature@0.2.0
  - unknown-error@0.2.0
  - parse-cwd@2.1.0

## 1.2.0

### Minor Changes

- bdde13d: With `check`, out-of-date files reject with a new `PopulateFilesCheckError` (extends `PopulateFilesError`), rather than a plain `Error`. The message is unchanged, and its `files` property lists each file and reason.

### Patch Changes

- 7e4c3b2: `homepage` points at the package's docs site page, which the README links too.
- d8baa7e: Document the error `check` throws, the errors of unsigned file types, absolute result paths and the `cwd` default in the README and JSDoc.
- 6f2cb13: The options type is exported as `PopulateOptions`, and `populateFiles` accepts a `readonly` array.
- Updated dependencies [d940d01]
- Updated dependencies [067c8d0]
- Updated dependencies [7e4c3b2]
- Updated dependencies [7bdadd1]
- Updated dependencies [2939d32]
- Updated dependencies [1e84296]
- Updated dependencies [0fe6d69]
  - parse-cwd@2.0.3
  - format-file@1.1.0
  - generated-signature@0.1.3
  - unknown-error@0.1.1

## 1.1.3

### Patch Changes

- 3857f4e: An empty `manifest` option is a path like any other, rather than meaning no manifest. Leave it out (or pass `null`, in populate-files) for none.

## 1.1.2

### Patch Changes

- 975c05d: `populateFiles` rejects with a `TypeError` when two entries resolve to the same `filePath`, instead of writing both in parallel.
- Updated dependencies [ba43b54]
- Updated dependencies [16c11b8]
  - format-file@1.0.3
  - generated-signature@0.1.1

## 1.1.1

### Patch Changes

- 73bfe20: An existing file that can't be read (e.g. `EACCES`, or a directory at the path) now fails with the read error, instead of being reported as `file-not-exist` and overwritten.

## 1.1.0

### Minor Changes

- 50bf351: Add a `manifest` option (`--manifest`): a run records every generated file in a `generated-signature` manifest, so edits to any file type (including JSON) are detected and not overwritten without `force`, and `clean` only removes files the manifest lists. Files can record `manifestInputs`. With `check` and `clean`, out-of-date and stale files are now reported in one error.
- 10f37ef: Add opt-in `signed: true` per file: content is signed with `generated-signature`, manual sections are kept when regenerating, and files that were edited outside manual sections (or never signed) are not overwritten unless `force` (`--force`) is set. `options` is now optional in the `PopulateFile`/`PopulateFiles` types, matching the docs.

### Patch Changes

- Updated dependencies [c6893ec]
- Updated dependencies [d8aecec]
- Updated dependencies [5018ce7]
- Updated dependencies [d4d116d]
  - generated-signature@0.1.0

## 1.0.2

### Patch Changes

- 3268880: Detect a missing directory with [`unknown-error`](https://www.npmjs.com/package/unknown-error)'s `hasCode`, replacing a hand-written check.
- Updated dependencies [10e4fe6]
  - unknown-error@0.1.0
  - format-file@1.0.2

## 1.0.1

### Patch Changes

- 15f5262: Fix README links that were broken on npm: relative links (such as WHY files and sibling packages) are now absolute, table-of-contents anchors match their headings, LICENSE badges point at the right path, and `repository` now names the package's directory in the monorepo.
- Updated dependencies [15f5262]
  - format-file@1.0.1
  - parse-cwd@2.0.1

## 1.0.0

### Major Changes

- eaae490: Increase node engine requirement

### Minor Changes

- ca44cd6: Add `clean` option which checks that entire directory is in sync
- a20b8a6: Add `target dir` option that writes output file paths with respect to directory

### Patch Changes

- d489ee1: Update dependencies: globby to 16.1.1, ci-info to 4.4.0, @swc/helpers to 0.5.19
- fe61321: Remove `haywire` (and `haywire-launcher`) dependency in favor of direct imports
- 2ae16b8: Update READMEs to be more agent friendly
- 6a6633f: Update dependencies: @swc/helpers@0.5.23, @types/sinon@21.0.1, ajv@8.20.0, fast-equals@6.0.4, globby@16.2.4, mocha@11.8.0, prettier@3.9.9, sinon@21.1.2, uint8array-extras@1.6.0, yargs@18.2.0
- Updated dependencies [a87d16e]
- Updated dependencies [bb9d03d]
- Updated dependencies [543c387]
- Updated dependencies [eaae490]
- Updated dependencies [2ae16b8]
- Updated dependencies [6a6633f]
  - format-file@1.0.0
  - parse-cwd@2.0.0

## 0.2.4

### Patch Changes

- e59da43: Remove references to archived packages
- 9694f33: Bump dependencies
- Updated dependencies [a389e60]
- Updated dependencies [2dfcf0d]
- Updated dependencies [9694f33]
  - format-file@0.1.5
  - haywire@0.1.8
  - parse-cwd@1.1.2

## 0.2.3

### Patch Changes

- 282a5b7: Bump license version
- 75d9ae4: Migrate to using per-package eslint CLI instead of Nx plugin
- Updated dependencies [282a5b7]
- Updated dependencies [75d9ae4]
  - format-file@0.1.4
  - parse-cwd@1.1.1
  - haywire@0.1.7

## 0.2.2

### Patch Changes

- 51d0c08: Add unit tests w/full test coverage
- 18cfe17: Add dev dependency on pnpm-dedicated-lockfile
- e3697e0: Add integration test
- 2c49726: Use local dependency of nx-update-ts-references
- 761204f: Refactor to use DI
- 5705fa7: Include test packages
- efd163f: Remove local files from publishing
- 37b2ec5: Move from nx-tsc to swc + tsc CLI
- 36d1c12: Bump dependencies
- Updated dependencies [18cfe17]
- Updated dependencies [2c49726]
- Updated dependencies [687a26a]
- Updated dependencies [b69df1e]
- Updated dependencies [efd163f]
- Updated dependencies [37b2ec5]
- Updated dependencies [36d1c12]
- Updated dependencies [25d162d]
  - format-file@0.1.3
  - parse-cwd@1.1.0
  - haywire@0.1.6

## 0.2.1

### Patch Changes

- Rebuilt package before publish

## 0.2.0

### Minor Changes

- b77dd42: Export type of methods alongside method

## 0.1.2

### Patch Changes

- e718f38: Update dependencies
- Updated dependencies [e718f38]
  - format-file@0.1.2

## 0.1.1

### Patch Changes

- Updated dependencies [f04c4fe]
  - format-file@0.1.1

## 0.1.0

### Minor Changes

- 374c2ec: Support null for populate files options

### Patch Changes

- 4e564e5: Bump Nx version
- bcd9e61: Bump dependencies
- 1387a8c: Bump sonarjs eslint and fix/ignore issues
- Updated dependencies [bcd9e61]
- Updated dependencies [24d8e87]
- Updated dependencies [c4af482]
  - format-file@0.1.0

## 0.0.6

### Patch Changes

- 3b3f77f: Bump dependencies
- 3285cb6: Bump biome version
- 9b58c82: Bump typescript version
- 41a9b84: Remove unused nyc dependency
- Updated dependencies [3b3f77f]
- Updated dependencies [3285cb6]
- Updated dependencies [9b58c82]
- Updated dependencies [231acc9]
  - format-file@0.0.8

## 0.0.5

### Patch Changes

- 1de1659: Omit CHANGELOG from publish
- 725510a: Include npmignore ignore file
- Updated dependencies [1de1659]
- Updated dependencies [725510a]
  - format-file@0.0.7

## 0.0.4

### Patch Changes

- format-file@0.0.6

## 0.0.3

### Patch Changes

- 31f81fa: Internal dependency updates
- 85c052c: Add README
- 86a26b1: Add README
- 3e7ee18: Dependency bumps
- f6a4729: Update year in LICENSE
- 9c786d0: Update dependencies
- Updated dependencies [31f81fa]
- Updated dependencies [3e7ee18]
- Updated dependencies [f6a4729]
- Updated dependencies [9c786d0]
  - format-file@0.0.5
