<div style="text-align:center">

# load-populate-files

The command line for populate-files, which writes or checks the files one config module describes.

[![npm package](https://badge.fury.io/js/load-populate-files.svg)](https://www.npmjs.com/package/load-populate-files)
[![License](https://img.shields.io/npm/l/load-populate-files.svg)](https://github.com/JacobLey/leyman/blob/main/apps/populate-files/load-populate-files/LICENSE)

</div>

`load-populate-files` runs [`populate-files`](https://www.npmjs.com/package/populate-files) from a config module. Instead of calling `populateFiles()` yourself, you default-export the list of files from a module, and `loadAndPopulateFiles()` (or the `load-populate-files` CLI) loads it and writes them. The module only describes what to generate, and the CLI, a script or an Nx target decides where and when to write it.

Guides and the full reference are on the [docs site](https://jacobley.github.io/leyman/packages/populate-files/), including [Config modules](https://jacobley.github.io/leyman/packages/populate-files/guides/config-modules) for this package.

## Contents

- [Install](#install)
- [Example](#example)
- [Usage](#usage)
- [API](#api)
  - [loadAndPopulateFiles](#loadandpopulatefilesparams-options)
- [Types](#types)
  - [PopulateFileParams](#populatefileparams)
- [Also See](#also-see)

## Install

```sh
npm i load-populate-files
```

## Example

```ts
// config.ts
export default [
    {
        filePath: './foo.json',
        content: { bar: 123 },
    },
    {
        filePath: './abc.js',
        content: `
            console.log('Hello World!');
        `,
    },
];

// index.ts
import { loadAndPopulateFiles } from 'load-populate-files';

await loadAndPopulateFiles({ filePath: './config.ts' });
```

## Usage

`load-populate-files` is an ESM module, and requires Node.js 24 or later. It must be `import`ed. To load from a CJS module, use dynamic import: `const { loadAndPopulateFiles } = await import('load-populate-files');`.

Instead of calling `populateFiles()` directly, export file configs from a dedicated config module, then point `loadAndPopulateFiles()` at that file. The config module is loaded with `import()`, so it must be a module Node can run. Node 24 runs a `.ts` file directly by [stripping its types](https://nodejs.org/api/typescript.html#type-stripping), as long as it only uses TypeScript syntax that can be erased (no `enum`, for example), imports other TypeScript files by their `.ts` path, and isn't inside `node_modules`. Otherwise, point at the compiled `.js`. Its default export may be a single config object or an array of configs.

This package is also available as a CLI:

```sh
pnpx load-populate-files --help
pnpx load-populate-files --file-path ./config.ts
```

## API

### `loadAndPopulateFiles(params, options?)`

Loads the config exported at `params.filePath` and passes it to [`populateFiles()`](https://www.npmjs.com/package/populate-files#populatefilesparams-options).

**Parameters**

| Parameter         | Type     | Default | Description                                                                                                  |
| ----------------- | -------- | ------- | ------------------------------------------------------------------------------------------------------------ |
| `params.filePath` | `string` | —       | Required. Path to the config module, resolved from `options.cwd`. When using the CLI, pass as `--file-path`. |
| `options`         | `object` | `{}`    | Optional. See [options](#options) below.                                                                     |

**Returns** `Promise<PopulationResponse[]>`, from `populateFiles()`.

**Throws** (rejects) `LoadPopulateFilesError` (exported, with the module's absolute `filePath`) if the module doesn't exist (`Config file not found: <path>`), has no default export, its default export is a function, or it isn't a valid config. Then the message has a line per problem, each at its entry, such as `- [1].filePath: must have required property 'filePath'`. An error the module throws while loading passes through as it is, as does Node's own `ERR_MODULE_NOT_FOUND` error for a module it imports that can't be found. Errors from `populateFiles()` (such as a `PopulateFilesCheckError` with `check`) pass through too.

The CLI prints a `LoadPopulateFilesError`, a failed `--ci` check, or a file it won't overwrite without `--force`, as what to do and the error behind it, without a stack trace, and exits with code 1. Any other error, including one the config module throws, prints its stack trace.

#### `options`

Options are passed through to the underlying `populateFiles()` call. They are also available as CLI flags.

| Property              | CLI flag                                     | Type            | Default                    | Description                                                                                                                                                                                                                                                              |
| --------------------- | -------------------------------------------- | --------------- | -------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `check`               | `--ci`, `--check` (`--no-ci` to write in CI) | `boolean`       | `true` in CI, else `false` | If `true`, fails if writing a file would change its content. Useful for verifying version-controlled files are up to date before deployment.                                                                                                                             |
| `dryRun`              | `--dry-run`                                  | `boolean`       | `false`                    | If `true`, does not write any files regardless of changes. Can still fail if `check` is `true`.                                                                                                                                                                          |
| `cwd`                 | `--cwd`                                      | `string \| URL` | `process.cwd()`            | Used as the current working directory for `filePath` and the `targetDir` and `manifest` paths. Must be an existing directory.                                                                                                                                            |
| `targetDir`           | `--target-dir`, `-t`                         | `string`        | `'.'`                      | Target directory for resolving output file paths. Resolved relative to `cwd`.                                                                                                                                                                                            |
| `clean`               | `--clean`                                    | `boolean`       | `false`                    | If `true`, removes the files the previous `manifest` lists that are no longer generated. In `--ci` mode, fails instead of removing. Without a `manifest`, fails unless `unsafeCleanUnlisted`.                                                                            |
| `unsafeCleanUnlisted` | `--unsafe-clean-unlisted`                    | `boolean`       | `false`                    | With `clean` and no `manifest`, removes every file in `targetDir` that was not generated, hand-written or not. Fails without `clean` or with a `manifest`. See [`populate-files`](https://www.npmjs.com/package/populate-files#migrating-from-clean-without-a-manifest). |
| `force`               | `--force`                                    | `boolean`       | `false`                    | Applies to `signed` files and the `manifest`. If `true`, overwrites files that were edited, are not signed or not listed, or are malformed. See [`populate-files`](https://www.npmjs.com/package/populate-files#signed-files).                                           |
| `manifest`            | `--manifest`                                 | `string`        | —                          | Path of a manifest (relative to `cwd`) recording the generated files, to detect edits to any file type and `clean` only files it lists. See [`populate-files`](https://www.npmjs.com/package/populate-files#manifest).                                                   |

## Types

### `PopulateFileParams`

The type of a single exported config entry, the same as the params accepted by `populateFiles()`. Use with the `satisfies` keyword to validate your config at compile time.

```ts
import type { PopulateFileParams } from 'load-populate-files';

export default {
    filePath: './foo.json',
    content: { bar: 123 },
} satisfies PopulateFileParams;
```

This type can also be imported directly from [`populate-files`](https://www.npmjs.com/package/populate-files).

Configs may set `signed: true` (with string content) to sign the file and keep its manual sections. See [signed files](https://www.npmjs.com/package/populate-files#signed-files).

## Migrating from `--clean` without `--manifest`

Before 2.0, `--clean` without `--manifest` removed every file in `--target-dir` that wasn't generated, which with the default `--target-dir` of `.` meant the whole project. It now fails. Add `--manifest` so `--clean` only removes files it wrote, or pass `--unsafe-clean-unlisted` to keep the old behavior on a directory that holds nothing but generated files.

## Also See

- [`populate-files`](https://www.npmjs.com/package/populate-files) — the underlying package that writes files; use directly when you don't need a separate config file
- [`parse-cwd`](https://www.npmjs.com/package/parse-cwd) — used internally to interpret the `cwd` option
