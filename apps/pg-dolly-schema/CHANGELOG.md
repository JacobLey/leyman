# pg-dolly-schema

## 0.3.0

### Minor Changes

- b5845a1: `schema.sql` is only written with the new `--write` flag. A command without it used to write on your machine. It now writes nothing there, and fails if the file is out of date, with a message that ends with how to write it. Add `--write`:
  
  ```sh
  pg-dolly-schema --migrate 'drizzle-kit migrate' --write
  ```
  
  Checking used to be the default in CI and writing anywhere else, so the same command did different things on different machines. It now checks everywhere. In CI, a command without a flag still checks, and `--no-check` and `--no-ci` still write. `--write` fails together with `--check` or `--ci`.
  
  For one command that writes on your machine and checks in CI, end it with `$(test -n "$CI" || echo --write)` in a POSIX shell.
  
  `snapshotSchema()` changed the same way: `check` defaults to `true`, and only `check: false` writes the file.

### Patch Changes

- Updated dependencies [dfa51d3]
- Updated dependencies [a1e91bd]
- Updated dependencies [80994fe]
- Updated dependencies [0af602e]
- Updated dependencies [cd567d3]
  - pg-dolly@0.6.1
  - populate-files@3.0.0

## 0.2.3

### Patch Changes

- 67ba4f7: Start the README's commands with `npx`, as a CLI installed in a project isn't on the shell's path.
- eb8b79a: `dumpSchema()` no longer changes text inside the dump. It used to collapse runs of blank lines everywhere, and drop any line starting with `\restrict`, so a function, default, comment or row holding either came back different from what the database had. Now it only drops the lines that vary from the header and the end, and the rest is as `pg_dump` wrote it.
  
  The blank lines `pg_dump` puts between statements are therefore kept, so an existing `schema.sql` differs from a new dump in blank lines alone, and `pg-dolly-schema --check` fails on it once. Run `pg-dolly-schema` again and commit the file.
- d57a13f: When it can't reach the server, or is refused, the CLI says which server and why, rather than printing a stack trace that doesn't mention `DATABASE_URL`.
- Updated dependencies [90c7975]
- Updated dependencies [7544026]
- Updated dependencies [ddcc6e2]
- Updated dependencies [c05316f]
- Updated dependencies [cc01ec2]
- Updated dependencies [32886fc]
- Updated dependencies [32886fc]
- Updated dependencies [c05316f]
- Updated dependencies [eb8b79a]
- Updated dependencies [611118b]
- Updated dependencies [c05316f]
- Updated dependencies [725e28b]
- Updated dependencies [611118b]
- Updated dependencies [725e28b]
- Updated dependencies [c05316f]
  - populate-files@2.1.4
  - pg-dolly@0.6.0
  - entry-script@4.4.0

## 0.2.2

### Patch Changes

- 492312f: Update dependencies: ci-info@4.5.0, fast-equals@6.4.3, ignore@7.0.17, semver@7.8.6, yargs@18.2.1
- Updated dependencies [492312f]
  - populate-files@2.1.3

## 0.2.1

### Patch Changes

- 4283493: The README states the supported Node.js version (24 or later), and that an invalid `--prefix` is reported by its message alone, like the CLI's other expected failures.
- 46bec35: `package.json` `types` names the declaration file (`.d.ts`), rather than the JavaScript file beside it. TypeScript resolved both to the same declarations, so nothing changes for consumers.
- Updated dependencies [5093e4b]
- Updated dependencies [27f61e4]
- Updated dependencies [957e121]
- Updated dependencies [4eacba9]
- Updated dependencies [2246467]
- Updated dependencies [103161c]
- Updated dependencies [46bec35]
  - entry-script@4.3.1
  - pg-dolly@0.5.1
  - populate-files@2.1.1

## 0.2.0

### Minor Changes

- 4de8746: - Export `PopulateFilesCheckError` (populate-files' class), which `snapshotSchema()` rejects with when the file is stale, so `instanceof` works without installing `populate-files`.

### Patch Changes

- 4de8746: - A failing `pg_dump` no longer prints the password in `DATABASE_URL`: the CLI prints `pg_dump`'s error without a stack trace and exits with code 1, and `snapshotSchema()` rejects with pg-dolly's `PgDollyDumpError`.
- Updated dependencies [4de8746]
- Updated dependencies [4de8746]
- Updated dependencies [4de8746]
- Updated dependencies [4de8746]
  - entry-script@4.3.0
  - pg-dolly@0.5.0
  - populate-files@2.1.0

## 0.1.6

### Patch Changes

- Updated dependencies [b250760]
- Updated dependencies [d3786ed]
- Updated dependencies [d3462ff]
- Updated dependencies [1939de1]
  - populate-files@2.0.0
  - pg-dolly@0.4.0

## 0.1.5

### Patch Changes

- 9c82c6d: Rewrite the README (and WHY file, where there is one) to introduce the problem before the package, in plainer prose.
- Updated dependencies [9e82d20]
- Updated dependencies [9c82c6d]
  - entry-script@4.2.2
  - pg-dolly@0.3.2
  - populate-files@1.2.4

## 0.1.4

### Patch Changes

- Updated dependencies [8461cca]
  - entry-script@4.2.0
  - pg-dolly@0.3.0
  - populate-files@1.2.1

## 0.1.3

### Patch Changes

- 9c4f7fb: Build the CLI directly with yargs, removing the `haywire` and `haywire-launcher` dependencies. Its commands and options are unchanged.

## 0.1.2

### Patch Changes

- 1796f85: Docs name `PopulateFilesCheckError` as the error of a failed check.
- 7e4c3b2: `homepage` points at the package's docs site page, which the README links too.
- 4234726: The CLI prints only the message of an expected failure (a failed migration, a missing `DATABASE_URL`, an outdated file with `--check`), without a stack trace, and exits with code 1.
- 8ca7953: Document in the README and `snapshotSchema()`'s JSDoc the errors that come from `pg-dolly` and `pg_dump`, and fix the link to `dumpSchema()`.
- Updated dependencies [dc1bbaa]
- Updated dependencies [4c6cc67]
- Updated dependencies [bfbffcf]
- Updated dependencies [7e4c3b2]
- Updated dependencies [86e2c1f]
- Updated dependencies [d8baa7e]
- Updated dependencies [bdde13d]
- Updated dependencies [6f2cb13]
- Updated dependencies [772efd5]
  - entry-script@4.1.2
  - haywire@2.0.4
  - haywire-launcher@1.1.1
  - pg-dolly@0.2.1
  - populate-files@1.2.0

## 0.1.1

### Patch Changes

- Updated dependencies [c610446]
- Updated dependencies [bec61e6]
- Updated dependencies [957ab53]
- Updated dependencies [107dea6]
- Updated dependencies [995c22e]
- Updated dependencies [4cbf98a]
- Updated dependencies [ebb730f]
- Updated dependencies [5d573ca]
- Updated dependencies [9da6083]
- Updated dependencies [9da6083]
- Updated dependencies [975c05d]
  - entry-script@4.1.1
  - haywire@2.0.2
  - haywire-launcher@1.1.0
  - pg-dolly@0.2.0
  - populate-files@1.1.2

## 0.1.0

### Minor Changes

- 42c8271: `--data <table>` keeps a table's rows in `schema.sql` too, e.g. the migration tool's own (`drizzle.__drizzle_migrations`), so a database built from the file knows its migrations ran, and migrating it does nothing.
- 7098ae6: `pg-dolly-schema --migrate <command>` keeps a `schema.sql` of what a project's migrations build: it migrates an empty database with the project's own command, dumps it, and writes the file, or in CI fails if the committed one is stale.

### Patch Changes

- Updated dependencies [ad1d881]
- Updated dependencies [38836cd]
- Updated dependencies [92dfdd2]
- Updated dependencies [7a53e51]
  - pg-dolly@0.1.0
