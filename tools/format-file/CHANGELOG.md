# format-file

## 2.2.0

### Minor Changes

- 32886fc: `formatText` takes a `fileName`, for text that is formatted by its whole name rather than its extension. Biome writes every array in a `package.json` on several lines, so `{ fileName: 'package.json' }` gives what `biome format package.json` does.
  
  populate-files uses it for object content, so a generated `package.json` passes the project's own format check. It was formatted like any other JSON file, and then either `biome format` or `check` failed.

### Patch Changes

- d753bd7: Biome is run several times when the files don't fit on one command line, which failed with `spawn E2BIG` (from about 32,000 characters of paths on Windows). A file whose name starts with `-` is formatted rather than read as an option, and `.biome.json` and `.biome.jsonc` count as a config, so a project with one isn't formatted by Prettier.
- Updated dependencies [995ec74]
- Updated dependencies [6cd853b]
- Updated dependencies [291197d]
- Updated dependencies [6cd853b]
- Updated dependencies [37cc2eb]
- Updated dependencies [003aa0b]
- Updated dependencies [9128617]
  - haywire@2.1.0

## 2.1.1

### Patch Changes

- 34563a8: The README's example showed `formatText` expanding a short JSON object over several lines, but Biome and Prettier keep it on one line with their default settings, so the example now shows that output. The README also states the Node.js version it requires (24 or later).
- 05047cd: Type-check the README's examples against the package's types.
- Updated dependencies [a4f30be]
- Updated dependencies [3eeb525]
- Updated dependencies [2c2ec8a]
  - haywire@2.0.11

## 2.1.0

### Minor Changes

- 4de8746: - Naming a formatter that isn't installed (`formatter: 'biome'` or `'prettier'`) rejects with the new `FormatterNotInstalledError`, naming the package to install. The default `formatter: 'inherit'`, or `unsafeFallback: true`, still leaves content unchanged.
  - Add a `cwd` option to `formatFile`, `formatFiles` and `formatText`: where the formatter's config is found from, Biome runs, and relative paths resolve from. It defaults to `process.cwd()`.
  - `formatText` accepts `ext: '.jsonc'`.

### Patch Changes

- 4de8746: - `formatText` returns the text unchanged when Biome's config turns formatting off for its language (e.g. `json.formatter.enabled: false`), instead of rejecting with `Biome failed to format`.
  - A missing file is left unchanged with Biome 2.6.9 and later too, as with Prettier, instead of rejecting with `Biome failed to format` (`fs/cantRead`).
  - Lower the optional peer ranges to the oldest versions tested: `@biomejs/biome` `^2.6.2` and `prettier` `^3.5.0`.
  - The published declarations no longer import Prettier's types, so a project with only Biome installed type-checks with `skipLibCheck: false`.
- Updated dependencies [4de8746]
  - haywire@2.0.10

## 2.0.0

### Major Changes

- 7951a62: Only the most preferred formatter runs, and a failure rejects with the new `FormatFileError` (with `formatter` and `cause`) instead of passing the files to the next formatter. Previously Biome wrote the files it could and exited with an error on one syntax error, and Prettier then reformatted the whole batch in its own style. A file excluded by Biome's `files.includes`, or one Biome doesn't support, made Biome exit with an error too, so Prettier formatted it. Biome now runs with `--no-errors-on-unmatched`, and Prettier likewise skips missing and unsupported files, so they are left unchanged without an error.
  
  To keep formatting best-effort, catch `FormatFileError`. `unsafeFallback: true` restores the old behavior exactly: each formatter in turn, and resolving even if all of them fail.

### Patch Changes

- 76a52d7: Document that `formatText` formats by extension only: path-matched settings such as Biome's `overrides` and `files.includes` don't apply.
- Updated dependencies [67434a9]
- Updated dependencies [c2fe089]
- Updated dependencies [f7504e3]
- Updated dependencies [81ec46e]
  - haywire@2.0.8

## 1.3.2

### Patch Changes

- 9e82d20: Rewrite the README (and WHY file, where there is one) to introduce the problem before the package, in plainer prose.
- Updated dependencies [9e82d20]
  - haywire@2.0.7

## 1.3.1

### Patch Changes

- 7537c11: Run Prettier in the calling process instead of starting its CLI for every call. Prettier is imported once, on first use, so after the first call formatting with Prettier no longer pays a Node.js start: a `formatText` call went from about 41 ms to 2.5 ms, and a 10-file `formatFiles` from about 66 ms to 10 ms (the first call of a process, which imports Prettier, from 46 ms to 33 ms and 70 ms to 45 ms). Results are the same as the CLI's: `.prettierignore`, `.editorconfig` and plugins named in the config still apply, and a file Prettier can't format is still left to the next formatter.

## 1.3.0

### Minor Changes

- 63ab973: Update dependencies: @biomejs/biome@2.6.4.

## 1.2.1

### Patch Changes

- 5932ded: Look for a Prettier config without importing Prettier, which took about as long as a Biome run, so a project formatting with Biome no longer loads it
- Updated dependencies [5f41957]
- Updated dependencies [53f1fd5]
  - haywire@2.0.5

## 1.2.0

### Minor Changes

- e68963c: Update dependencies: @biomejs/biome@2.6.3. Biome 2.6 formats YAML, so without a Prettier config YAML files now go to Biome rather than falling back to Prettier.

### Patch Changes

- 289e7fb: Only format Markdown with Prettier, since Biome 2.6 formats YAML frontmatter as a heading unless a project opts in with `markdown.parser.frontmatter`.

## 1.1.0

### Minor Changes

- 7bdadd1: Format files that `.gitignore` lists. Biome now runs with `--vcs-enabled=false` and Prettier with `--ignore-path=.prettierignore`, so a generated file in an ignored folder is no longer left unformatted, and Biome 2.5.15 and later no longer crash on files outside the project. Biome's `files.includes` and `.prettierignore` still apply.

### Patch Changes

- 067c8d0: `formatFiles` accepts a `readonly` array. `FileFormatterOptions` and `TextFormatterOptions` are exported as types.
- 0fe6d69: Document that formatter failures never throw, how `inherit` picks a formatter, and that the option types are not exported, in the README and JSDoc.
- Updated dependencies [4c6cc67]
- Updated dependencies [bfbffcf]
- Updated dependencies [7e4c3b2]
  - haywire@2.0.4

## 1.0.3

### Patch Changes

- ba43b54: `formatText` formats through stdin, as if the text were a file in the current working directory, so the project's Prettier configuration applies. It used to format a temporary file in the OS temp directory, where Prettier found no configuration and used its defaults. `tmp-promise` is no longer a dependency.
- Updated dependencies [bec61e6]
- Updated dependencies [995c22e]
- Updated dependencies [4cbf98a]
  - haywire@2.0.2

## 1.0.2

### Patch Changes

- Updated dependencies [23a101a]
- Updated dependencies [981857a]
- Updated dependencies [20d431b]
- Updated dependencies [54037a8]
- Updated dependencies [2851c68]
- Updated dependencies [f6c298e]
  - haywire@2.0.0

## 1.0.1

### Patch Changes

- 15f5262: Fix README links that were broken on npm: relative links (such as WHY files and sibling packages) are now absolute, table-of-contents anchors match their headings, LICENSE badges point at the right path, and `repository` now names the package's directory in the monorepo.
- Updated dependencies [a59b9b4]
- Updated dependencies [474fda9]
- Updated dependencies [5ecdfe1]
- Updated dependencies [898a75c]
- Updated dependencies [15f5262]
- Updated dependencies [ac478a2]
  - haywire@1.1.0

## 1.0.0

### Major Changes

- eaae490: Increase node engine requirement

### Minor Changes

- a87d16e: Update dependencies: @biomejs/biome@2.5.14
- 6a6633f: Update dependencies: @swc/helpers@0.5.23, @types/sinon@21.0.1, ajv@8.20.0, fast-equals@6.0.4, globby@16.2.4, mocha@11.8.0, prettier@3.9.9, sinon@21.1.2, uint8array-extras@1.6.0, yargs@18.2.0

### Patch Changes

- bb9d03d: Remove `haywire` dependency in favor of direct imports and constructor defaults
- 543c387: Inject formatter install paths with `haywire`, and look up all other dependencies directly. Detect a prettier config in the current directory (previously only parent directories were searched)
- 2ae16b8: Update READMEs to be more agent friendly
- Updated dependencies [9221852]
- Updated dependencies [3651dbf]
- Updated dependencies [f8cdb0e]
- Updated dependencies [eaae490]
- Updated dependencies [2ae16b8]
- Updated dependencies [b87bd62]
  - haywire@1.0.0

## 0.1.5

### Patch Changes

- a389e60: Remove unused dev dependency
- 9694f33: Bump dependencies
- Updated dependencies [2dfcf0d]
- Updated dependencies [9694f33]
  - haywire@0.1.8

## 0.1.4

### Patch Changes

- 282a5b7: Bump license version
- 75d9ae4: Migrate to using per-package eslint CLI instead of Nx plugin
- Updated dependencies [282a5b7]
- Updated dependencies [75d9ae4]
  - haywire@0.1.7

## 0.1.3

### Patch Changes

- 18cfe17: Add dev dependency on pnpm-dedicated-lockfile
- 2c49726: Use local dependency of nx-update-ts-references
- b69df1e: Include internal dev dependency on tmp types
- efd163f: Remove local files from publishing
- 37b2ec5: Move from nx-tsc to swc + tsc CLI
- 36d1c12: Bump dependencies
- 25d162d: Remove unused tsconfig settings
- Updated dependencies [18cfe17]
- Updated dependencies [efd163f]
- Updated dependencies [37b2ec5]
- Updated dependencies [36d1c12]
  - haywire@0.1.6

## 0.1.2

### Patch Changes

- e718f38: Update dependencies
- Updated dependencies [e718f38]
  - haywire@0.1.5

## 0.1.1

### Patch Changes

- f04c4fe: Remove unused type dependencies
  - haywire@0.1.4

## 0.1.0

### Minor Changes

- 24d8e87: Enforce no-magic numbers/strings

### Patch Changes

- bcd9e61: Bump dependencies
- c4af482: Enforce type-file coverage via explicit test suite
- Updated dependencies [19d5289]
- Updated dependencies [784035c]
- Updated dependencies [bcd9e61]
- Updated dependencies [cbb9ef5]
- Updated dependencies [24d8e87]
- Updated dependencies [1387a8c]
- Updated dependencies [c4af482]
  - haywire@0.1.4

## 0.0.8

### Patch Changes

- 3b3f77f: Bump dependencies
- 3285cb6: Bump biome version
- 9b58c82: Bump typescript version
- 231acc9: Bump eslint import. Apply/ignore changes
- Updated dependencies [3b3f77f]
- Updated dependencies [3285cb6]
- Updated dependencies [7d6f471]
- Updated dependencies [9b58c82]
- Updated dependencies [231acc9]
- Updated dependencies [ff72123]
  - haywire@0.1.3

## 0.0.7

### Patch Changes

- 1de1659: Omit CHANGELOG from publish
- 725510a: Include npmignore ignore file
- Updated dependencies [1de1659]
- Updated dependencies [725510a]
  - haywire@0.1.2

## 0.0.6

### Patch Changes

- Updated dependencies
  - haywire@0.1.1

## 0.0.5

### Patch Changes

- 31f81fa: Internal dependency updates
- 3e7ee18: Dependency bumps
- f6a4729: Update year in LICENSE
- 9c786d0: Update dependencies
- Updated dependencies [3dc29d2]
- Updated dependencies [31f81fa]
- Updated dependencies [3e7ee18]
- Updated dependencies [f6a4729]
- Updated dependencies [cab8478]
- Updated dependencies [c2c0990]
- Updated dependencies [9c786d0]
- Updated dependencies [5984ed5]
  - haywire@0.1.0
