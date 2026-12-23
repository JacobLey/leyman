<div style="text-align:center">

# barrelify

Writes TypeScript barrel files (an index.ts that re-exports its directory) with import extensions that resolve under Node ESM, and checks in CI that they are up to date.

[![npm package](https://badge.fury.io/js/barrelify.svg)](https://www.npmjs.com/package/barrelify)
[![License](https://img.shields.io/npm/l/barrelify.svg)](https://github.com/JacobLey/leyman/blob/main/apps/barrelify/LICENSE)

</div>

A barrel file is an `index.ts` that re-exports the other files in its directory. Keeping one up to date by hand is easy to forget, and under Node ESM (or TypeScript's `nodenext` resolution) each specifier also needs the right extension, like `./foo.js` for `foo.ts` and `./foo.cjs` for `foo.cts`.

`barrelify` scans your directories for `index.ts` files that start with a `// AUTO-BARREL` comment, and rewrites each one as a barrel of the other TypeScript files in its directory. It doesn't create files, and leaves hand-written barrels alone. Every export uses an extension that resolves (`./foo.js`, `./foo.cjs` or `./foo.mjs`, and `./Button.js` for a `.tsx` component), never an extensionless path, so the barrels work under Node ESM and `nodenext`.

It reads the nearest `package.json` `"type"`, and only re-exports files the barrel can actually load, so a CommonJS barrel doesn't re-export an `.mts` file. A line you change to `export type *` stays type-only on later runs.

Barrel files should be committed. `barrelify --write` writes them, and `barrelify` alone writes nothing and fails when one is out of date, so CI catches a barrel nobody regenerated.

Guides and the full reference are on the [docs site](https://jacobley.github.io/leyman/packages/barrelify/).

## Contents

- [Install](#install)
- [Example](#example)
- [Usage](#usage)
- [API](#api)
  - [barrelify](#barrelifyoptions)
- [CLI](#cli)
- [Upgrading to 3.0](#upgrading-to-30)
- [Compared to alternatives](#compared-to-alternatives)

## Install

```sh
npm i barrelify --save-dev
```

## Example

Given file structure:

```
/
├─┬ cjs
│ ├── package.json // { "type": "commonjs" }
│ ├── cts.cts
│ ├── ts.ts
│ ├── esm.mts
│ └── index.ts // AUTO-BARREL
├─┬ esm
│ ├── package.json // { "type": "module" }
│ ├── cts.cts
│ ├── ts.ts
│ ├── esm.mts
│ └── index.ts // AUTO-BARREL
└─┬ ignore
  ├── foo.ts
  └── index.ts // _not_ AUTO-BARREL
```

`npx barrelify --write` rewrites:

/cjs/index.ts:
<!-- twoslash
// @filename: cts.d.cts
export declare const fromCts: 1;
// @filename: ts.ts
export const fromTs = 3;
// @filename: index.ts
-->
```ts
// AUTO-BARREL

export * from './cts.cjs';
export * from './ts.js';
```

/esm/index.ts:
<!-- twoslash
// @filename: cts.d.cts
export declare const fromCts: 1;
// @filename: esm.mts
export const fromEsm = 2;
// @filename: ts.ts
export const fromTs = 3;
// @filename: index.ts
-->
```ts
// AUTO-BARREL

export * from './cts.cjs';
export * from './esm.mjs';
export * from './ts.js';
```

The `// AUTO-BARREL` comment is preserved so subsequent runs stay in sync.

## Usage

`barrelify` is an ESM module, and requires Node.js 24 or later. It _must_ be `import`ed. To load from a CJS module, use dynamic import: `const { barrelify } = await import('barrelify');`.

It is also available as a [CLI](#cli) via `npx barrel` or `npx barrelify`.

By default barrels are checked: nothing is written, and barrelify fails when one would change. `--write` (`check: false` from code) writes them. The default is the same everywhere. For one command, such as an npm script, that writes on your machine and checks in CI, add `--write` only when `CI` is empty, which a POSIX shell can do:

```sh
barrelify $(test -n "$CI" || echo --write)
```

Mark any `index.ts` (or `index.tsx`, `index.cts`, `index.mts`) file you want managed with `// AUTO-BARREL` as the first line of the file. The first line must be exactly that, or `// AUTO-BARREL subdirectories`. Barrelify fails on a marker that is written another way (`//AUTO-BARREL`, or a misspelt `subdirectories`) or is on another line, rather than leave the file as it is. Barrelify doesn't create new index files, and only rewrites files that are already opted in. Each barrel re-exports its sibling `.ts`, `.cts`, `.mts` and `.tsx` files, sorted by name in UTF-16 code unit order, so `Zeta.ts` comes before `alpha.ts` (if `foo.ts` and `foo.tsx` both exist, `./foo.js` is exported once). Subdirectories are only re-exported when the marker is `// AUTO-BARREL subdirectories`, and then each subdirectory with its own index file is exported as `export * from './sub/index.js';`. Declaration files (`.d.ts`, `.d.css.ts`) are skipped. `export *` leaves out default exports, and TypeScript reports two files that export the same name as an error (TS2308), so rename one of the exports or `exclude` a file. `.tsx` files follow the same ESM/CJS rules as `.ts`, and are exported as `.js`, matching TypeScript's `react-jsx` output.

To re-export a file's types only, change its line to `export type * from './foo.js';`. Barrelify keeps it type-only when it rewrites the file.

Everything below the marker is replaced, so barrelify fails, before writing anything, when a barrel has a line that it doesn't write itself, such as `export const version = 1;`, `export { default as Foo } from './foo.js';` or a comment. Put those in another file in the directory, and the barrel exports that. An export of a file that is gone is just removed. Double quotes and a missing semicolon are fine, and are rewritten in barrelify's own style.

Which siblings are exported depends on the barrel's own extension and the `"type"` of the nearest `package.json` (a nested `package.json` changes it for the folders below; a malformed one is an error). `.ts` and `.tsx` are ESM only when `"type": "module"`; `.mts` is always ESM and `.cts` always CommonJS. A CommonJS barrel leaves out ESM files. Node.js 22.12 and later can `require` them, but earlier versions can't, and no version can when they use top-level `await`, so:

| Barrel                  | `"type": "module"`            | `"type": "commonjs"` or unset |
| ----------------------- | ----------------------------- | ----------------------------- |
| `index.ts`, `index.tsx` | `.ts`, `.tsx`, `.cts`, `.mts` | `.ts`, `.tsx`, `.cts`         |
| `index.mts`             | `.ts`, `.tsx`, `.cts`, `.mts` | `.ts`, `.tsx`, `.cts`, `.mts` |
| `index.cts`             | `.cts`                        | `.ts`, `.tsx`, `.cts`         |

To export a `.mts` file from a package that is CommonJS, rename the barrel to `index.mts`.

Always ignores `.gitignore`-d paths (matching case exactly) and `node_modules`. Links to directories aren't searched for index files. Barrel files should be checked into version control.

Two options narrow what barrelify touches. `ignore` skips index files: a matched index file isn't rewritten, but a barrel above it with `subdirectories` still exports it. `exclude` leaves files out of barrels: a matched file isn't exported by the barrel beside it (for example test files, `exclude: ['**/*.test.tsx']`), and a matched subdirectory index file leaves that subdirectory out, while a matched index file is still rewritten itself. In both, `\` is a path separator on every platform rather than an escape, so match a directory like `[id]` with `?id?/**`.

## API

### `barrelify(options?)`

Programmatic entry point. Scans for `// AUTO-BARREL` index files and checks that they have the correct barrel exports, or with `check: false` rewrites them.

**Parameters**

| Parameter | Type     | Default | Description                        |
| --------- | -------- | ------- | ---------------------------------- |
| `options` | `object` | `{}`    | Optional. See [Options](#options). |

**Returns** `Promise<string[]>`, the absolute paths of the barrel files that changed (or would change, with `dryRun`), sorted by UTF-16 code unit.

**Throws** (rejects) a `BarrelifyCheckError` with `check` (the default) when any barrel is out of date. Its `files` are their absolute paths. A `BarrelifyNoBarrelsError`, with the directory in `cwd`, when there is no barrel, unless `unsafeAllowNone` is set. Both errors are exported, and extend the abstract `BarrelifyError`. A `TypeError` when both `check` and `unsafeCheckInCi` are given. An `Error` with `Directory not found: <path>` if `cwd` doesn't exist, if the nearest `package.json` of a barrel is malformed, if an index file has a marker that isn't exact or isn't its first line, or if a barrel has a line that barrelify doesn't write, before writing any barrel.

```ts
import { barrelify } from 'barrelify';

await barrelify({ check: false, cwd: './src', ignore: ['**/generated/**'] });
```

#### Options

The options type isn't exported by name. Use `Parameters<typeof barrelify>[0]` to type a variable that holds them.

| Option            | Type                | Default                          | Description                                                                                                                                                                                                    |
| ----------------- | ------------------- | -------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `cwd`             | `string \| URL`     | `process.cwd()`                  | Root directory to start searching for index files. Searches recursively. A relative path is resolved from `process.cwd()`, and a file path means its parent directory.                                         |
| `check`           | `boolean`           | `true`, or `false` with `dryRun` | If `true`, writes nothing, and fails if any barrel is out of date. Only `false` writes files.                                                                                                                  |
| `unsafeCheckInCi` | `boolean`           | `false`                          | If `true`, checks in CI, as [`ci-info`](https://www.npmjs.com/package/ci-info) detects it, and writes anywhere else. Throws a `TypeError` when `check` is given too. See [Upgrading to 3.0](#upgrading-to-30). |
| `dryRun`          | `boolean`           | `false`                          | If `true`, writes nothing and doesn't fail on barrels that are out of date, so the result says what would be written. With `check: true` it still fails.                                                       |
| `ignore`          | `readonly string[]` | `[]`                             | Glob patterns for index files to skip (not rewritten), relative to `cwd`. Files they match are still exported.                                                                                                 |
| `exclude`         | `readonly string[]` | `[]`                             | Glob patterns for files to leave out of barrels (not exported), relative to `cwd`, such as `'**/*.test.tsx'`.                                                                                                  |
| `unsafeAllowNone` | `boolean`           | `false`                          | If `true`, a directory without any barrel passes, for a script that runs in every package. Otherwise it fails, as a wrong `cwd` or a missing marker would look the same as barrels that are up to date.        |

## CLI

```sh
npx barrel [options]
npx barrelify [options]
```

| Flag                   | Description                                                                                                                                                                                             |
| ---------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `--write`              | Write the barrel files. Without it, nothing is written, and the command prints the barrels that are out of date and exits with a non-zero code if there are any. The error ends with how to write them. |
| `--check`, `--ci`      | Don't write, and fail if any barrel is out of date, as without `--write`. `--no-check` and `--no-ci` are the same as `--write`. Fails together with `--write`.                                          |
| `--unsafe-check-in-ci` | Check in CI, as [`ci-info`](https://www.npmjs.com/package/ci-info) detects it, and write anywhere else. Fails together with any of the flags above. See [Upgrading to 3.0](#upgrading-to-30).           |
| `--cwd <path>`         | Root directory to search. Defaults to `process.cwd()`. Fails if it doesn't exist, or is passed twice.                                                                                                   |
| `--dry-run`            | Compute barrel output without writing files. Prints the barrel files that would change, and doesn't fail on them unless `--check` is given.                                                             |
| `--ignore <globs...>`  | Glob patterns for index files to skip (not rewritten), relative to `--cwd`. Files they match are still exported.                                                                                        |
| `--exclude <globs...>` | Glob patterns for files to leave out of barrels (not exported), relative to `--cwd`.                                                                                                                    |
| `--unsafe-allow-none`  | Pass when there is no barrel, for a script that runs in every package. Otherwise that fails.                                                                                                            |

```sh
npx barrel                        # fail if any barrel file is out of date
npx barrel --write                # write them
npx barrel --write --cwd ./src    # limit search to ./src
npx barrel --dry-run              # preview changes without writing or failing
npx barrel --write --ignore '**/generated/**'
npx barrel --write --exclude '**/*.test.tsx'
```

## Upgrading to 3.0

Barrels are only written with `--write`, or `check: false` from code. The command used to check only in CI, and now checks everywhere, so one that writes barrels on your machine fails there until you add `--write`. The error says so. In CI, a command without a flag keeps checking, and one with `--no-ci` or `--no-check` keeps writing, as those flags still work. The exception is `--dry-run` without `--check`, which used to check in CI. It now writes nothing and passes, so add `--check` if CI relied on it.

`barrelify()` used to write wherever it ran, and now rejects with a `BarrelifyCheckError` when a barrel is out of date. Pass `check: false` to keep writing. A call with `dryRun: true` still returns the barrels that would change.

For one command that does both, see [Usage](#usage). `--unsafe-check-in-ci` (`unsafeCheckInCi: true`) brings back the command's old default. It is meant for migrating, and is `unsafe` because what the same command does then depends on where it runs.

The other changes in 3.0 are in [UPGRADING.md](https://github.com/JacobLey/leyman/blob/main/apps/barrelify/UPGRADING.md).

## Compared to alternatives

[barrelsby](https://www.npmjs.com/package/barrelsby) and [ctix](https://www.npmjs.com/package/ctix) generate barrels across a directory tree from configuration. barrelify keeps one opt-in marker per file, and no config.
