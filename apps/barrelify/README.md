<div style="text-align:center">

# barrelify

Writes TypeScript barrel files (an index.ts that re-exports its directory) with import extensions that resolve under Node ESM, and checks in CI that they are up to date.

[![npm package](https://badge.fury.io/js/barrelify.svg)](https://www.npmjs.com/package/barrelify)
[![License](https://img.shields.io/npm/l/barrelify.svg)](https://github.com/JacobLey/leyman/blob/main/apps/barrelify/LICENSE)

</div>

A barrel file is an `index.ts` that re-exports the other files in its directory. Keeping one up to date by hand is easy to forget, and under Node ESM (or TypeScript's `nodenext` resolution) each specifier also needs the right extension, like `./foo.js` for `foo.ts` and `./foo.cjs` for `foo.cts`.

`barrelify` scans your directories for `index.ts` files that start with a `// AUTO-BARREL` comment, and rewrites each one as a barrel of the other TypeScript files in its directory. It doesn't create files, and leaves hand-written barrels alone. Every export uses an extension that resolves (`./foo.js`, `./foo.cjs` or `./foo.mjs`, and `./Button.js` for a `.tsx` component), never an extensionless path, so the barrels work under Node ESM and `nodenext`.

It reads the nearest `package.json` `"type"`, and only re-exports files the barrel can actually load, so a CommonJS barrel doesn't re-export an `.mts` file. A line you change to `export type *` stays type-only on later runs.

Barrel files should be committed. `barrel --ci` fails when a committed barrel is out of date.

Guides and the full reference are on the [docs site](https://jacobley.github.io/leyman/packages/barrelify/).

## Contents

- [Install](#install)
- [Example](#example)
- [Usage](#usage)
- [API](#api)
  - [barrelify](#barrelifyoptions)
- [CLI](#cli)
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

`npx barrelify` rewrites:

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

It is also available as a CLI via `npx barrel` or `npx barrelify`.

Mark any `index.ts` (or `index.tsx`, `index.cts`, `index.mts`) file you want managed with `// AUTO-BARREL` as the first line of the file. The first line must be exactly that, or `// AUTO-BARREL subdirectories`: barrelify fails on any other line that starts with the marker, so a misspelt `subdirectories` can't silently drop exports. Barrelify doesn't create new index files, and only rewrites files that are already opted in. Each barrel re-exports its sibling `.ts`, `.cts`, `.mts` and `.tsx` files, sorted by name in UTF-16 code unit order, so `Zeta.ts` comes before `alpha.ts` (if `foo.ts` and `foo.tsx` both exist, `./foo.js` is exported once). Subdirectories are only re-exported when the marker is `// AUTO-BARREL subdirectories`, and then each subdirectory with its own index file is exported as `export * from './sub/index.js';`. Declaration files (`.d.ts`, `.d.css.ts`) are skipped. `export *` leaves out default exports, and TypeScript reports two files that export the same name as an error (TS2308), so rename one of the exports or `exclude` a file. `.tsx` files follow the same ESM/CJS rules as `.ts`, and are exported as `.js`, matching TypeScript's `react-jsx` output.

To re-export a file's types only, change its line to `export type * from './foo.js';`. Barrelify keeps it type-only when it rewrites the file.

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

Programmatic entry point. Scans for `// AUTO-BARREL` index files and rewrites them with correct barrel exports.

**Parameters**

| Parameter | Type     | Default | Description                        |
| --------- | -------- | ------- | ---------------------------------- |
| `options` | `object` | `{}`    | Optional. See [Options](#options). |

**Returns** `Promise<string[]>`, the absolute paths of the barrel files that changed (or would change, with `dryRun`), sorted by UTF-16 code unit.

**Throws** (rejects) `Error` with `Directory not found: <path>` if `cwd` doesn't exist, if the nearest `package.json` of a barrel is malformed, or if the first line of an index file starts with the marker but isn't one, before writing any barrel. There is no `ci` option, so to check from code, call with `dryRun: true` and fail when the result is not empty.

```ts
import { barrelify } from 'barrelify';

await barrelify({ cwd: './src', ignore: ['**/generated/**'] });
```

#### Options

The options type isn't exported by name. Use `Parameters<typeof barrelify>[0]` to type a variable that holds them.

| Option    | Type                | Default         | Description                                                                                                                                                            |
| --------- | ------------------- | --------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `cwd`     | `string \| URL`     | `process.cwd()` | Root directory to start searching for index files. Searches recursively. A relative path is resolved from `process.cwd()`, and a file path means its parent directory. |
| `dryRun`  | `boolean`           | `false`         | If `true`, computes barrel output but does not write any files.                                                                                                        |
| `ignore`  | `readonly string[]` | `[]`            | Glob patterns for index files to skip (not rewritten), relative to `cwd`. Files they match are still exported.                                                         |
| `exclude` | `readonly string[]` | `[]`            | Glob patterns for files to leave out of barrels (not exported), relative to `cwd`, such as `'**/*.test.tsx'`.                                                          |

## CLI

```sh
npx barrel [options]
npx barrelify [options]
```

| Flag                   | Description                                                                                                                                                                                                                                     |
| ---------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `--ci`, `--check`      | Dry-run mode that prints the out-of-sync barrel files and exits with a non-zero code (error `Barrel files are out of date. Run barrel without --ci to update them`) if there are any. On by default in CI; pass `--no-ci` to write files there. |
| `--cwd <path>`         | Root directory to search. Defaults to `process.cwd()`.                                                                                                                                                                                          |
| `--dry-run`            | Compute barrel output without writing files. Prints the barrel files that would change.                                                                                                                                                         |
| `--ignore <globs...>`  | Glob patterns for index files to skip (not rewritten), relative to `--cwd`. Files they match are still exported.                                                                                                                                |
| `--exclude <globs...>` | Glob patterns for files to leave out of barrels (not exported), relative to `--cwd`.                                                                                                                                                            |

```sh
npx barrel --ci           # fail if any barrel file is stale
npx barrel --cwd ./src    # limit search to ./src
npx barrel --dry-run      # preview changes without writing
npx barrel --ignore '**/generated/**'
npx barrel --exclude '**/*.test.tsx'
```

## Compared to alternatives

[barrelsby](https://www.npmjs.com/package/barrelsby) and [ctix](https://www.npmjs.com/package/ctix) generate barrels across a directory tree from configuration. barrelify keeps one opt-in marker per file, and no config.
