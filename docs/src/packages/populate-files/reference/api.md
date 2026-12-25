---
description: populateFile, populateFiles and loadAndPopulateFiles, with every param, option, result and error.
---

# API

Both packages are ESM only. From CommonJS, load them with a dynamic import: `const { populateFiles } = await import('populate-files');`.

## `populateFile(params, options?)`

Checks one file, or with `check: false` writes it. From `populate-files`.

```ts
import { populateFile } from 'populate-files';

const result = await populateFile({ filePath: 'port.json', content: { port: 1 } }, { check: false });
//    ^?
```

**Returns** `Promise<PopulationResponse>`: whether the file was written (or, with `dryRun`, would be), and why:

| `updated` | `reason`            | Meaning                                                 |
| --------- | ------------------- | ------------------------------------------------------- |
| `false`   |                     | The file already had this content.                      |
| `true`    | `'file-not-exist'`  | The file was created.                                   |
| `true`    | `'content-changed'` | The file was overwritten.                               |
| `true`    | `'stale-file'`      | The file was removed by `clean` (`populateFiles` only). |

With `check`, which is the default, any of the `updated` results throws a `PopulateFilesCheckError` instead: `File <path> not up to date. Reason: <reason>`, and for `content-changed` the first line that differs, as it would be written and as it is (`(line 3: expected "  \"b\": 2,", found "  \"b\": 3,")`). When `check` was only the default, the message ends with ``Pass `check: false` to write the changes.`` Its `files` lists each file and reason, with that `difference` for a changed file.

### `params`

| Property         | Type                                        | Default | Description                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| ---------------- | ------------------------------------------- | ------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `filePath`       | `string`                                    | —       | Required. Path of the file, resolved from `targetDir`.                                                                                                                                                                                                                                                                                                                                                                                                                |
| `content`        | `string \| Uint8Array \| object \| Promise` | —       | Required. A string or `Uint8Array` is written as is. Any other object is serialized as JSON indented by 2 spaces with a trailing newline, then formatted with the project's Biome or Prettier config (found from `cwd`) if either is installed, as a file of that name when it ends in `.json`, and fails if [JSON would lose part of it](#object-content). A `Promise` resolving to any of these is awaited. Must be a string (or a `Promise` of one) when `signed`. |
| `signed`         | `boolean`                                   | `false` | Sign the file and keep its manual sections. See [Signed files](/packages/populate-files/guides/signed-files).                                                                                                                                                                                                                                                                                                                                                         |
| `manifestInputs` | `Record<string, string>`                    | —       | Recorded in the file's entry in the `manifest`. Throws a `TypeError` without one. See [Recording inputs](/packages/populate-files/guides/manifest#recording-inputs).                                                                                                                                                                                                                                                                                                  |

The type is `PopulateFileParams`, exported by both packages. `signed: true` narrows `content` to strings:

```ts
// @errors: 1360
import type { PopulateFileParams } from 'populate-files';

const file = {
    filePath: 'data.ts',
    content: { a: 1 },
    signed: true,
} satisfies PopulateFileParams;
```

#### Object content

An object is written as `JSON.stringify` writes it. An object with a `toJSON` method, such as a `Date`, is written as what that returns, an instance of a class as its fields, and a property that is `undefined` is left out.

`JSON.stringify` also has values it drops or replaces without an error. Those reject with a `TypeError` that names the file and where the value is, so that a file never holds less than you passed:

```
TypeError: JSON would lose content.servers[1].port, which is NaN, in the content of /repo/generated/config.json. Convert it to what the file should hold, or pass `JSON.stringify(...)` as the content to write it regardless
```

| Value                                                                                         | `JSON.stringify` writes            |
| --------------------------------------------------------------------------------------------- | ---------------------------------- |
| `NaN`, `Infinity`                                                                             | `null`                             |
| `undefined` in an array                                                                       | `null`                             |
| a `Map`, `Set` or `Error`                                                                     | `{}`, or only the fields added     |
| a typed array                                                                                 | an object with a key for each item |
| another instance of a class with no properties of its own: a `Blob`, a `RegExp`, a promise... | `{}`                               |
| a function or symbol                                                                          | nothing, or `null` in an array     |
| a bigint                                                                                      | nothing: it throws                 |

Convert the value first, such as a `Map` with `Object.fromEntries(map)`.

### `options`

| Option                | Type            | Default                          | Description                                                                                                                                                                                                                                                                     |
| --------------------- | --------------- | -------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `check`               | `boolean`       | `true`, or `false` with `dryRun` | Don't write. Throw if any file would be created, changed or removed. Only `false` writes files.                                                                                                                                                                                 |
| `unsafeCheckInCi`     | `boolean`       | `false`                          | `check` in CI, as [ci-info](https://www.npmjs.com/package/ci-info) detects it, and write anywhere else. Throws a `TypeError` with `check`. It is `unsafe` because what the same call does then depends on where it runs.                                                        |
| `dryRun`              | `boolean`       | `false`                          | Don't write, but return what would change. Doesn't throw for files that are out of date, unless `check` is `true`.                                                                                                                                                              |
| `cwd`                 | `string \| URL` | the current directory            | Directory that `targetDir` and `manifest` are resolved from, and the formatter config for object `content` and the manifest is found from.                                                                                                                                      |
| `targetDir`           | `string`        | `'.'`                            | Directory that `filePath`s are resolved from, relative to `cwd`.                                                                                                                                                                                                                |
| `clean`               | `boolean`       | `false`                          | `populateFiles` only, and a `TypeError` with `populateFile`. Remove the files the previous `manifest` lists that are no longer generated. Throws a `TypeError` without a `manifest`, unless `unsafeCleanUnlisted`. See [Clean](/packages/populate-files/guides/manifest#clean). |
| `unsafeCleanUnlisted` | `boolean`       | `false`                          | `populateFiles` only, with `clean` and no `manifest`. Remove every other file in `targetDir`, hand-written or not. Throws a `TypeError` without `clean` or with a `manifest`.                                                                                                   |
| `force`               | `boolean`       | `false`                          | Overwrite or remove files despite an [ownership error](#errors), and drop orphaned and conflicted manual sections.                                                                                                                                                              |
| `manifest`            | `string`        | —                                | Path of a [manifest](/packages/populate-files/guides/manifest) recording the generated files, relative to `cwd`.                                                                                                                                                                |

## `populateFiles(params, options?)`

Checks several files in parallel, or with `check: false` writes them. From `populate-files`. `params` is an array of [`populateFile` params](#params), with unique `filePath`s (it rejects with a `TypeError` if two resolve to the same path or one is the `manifest`, if `clean` or `manifestInputs` have no `manifest`, or if both `check` and `unsafeCheckInCi` are given), and `options` are the [same](#options).

```ts
import { populateFiles } from 'populate-files';

const results = await populateFiles(
    [
        { filePath: 'a.json', content: { a: 1 } },
        { filePath: 'b.txt', content: 'b\n' },
    ],
    { check: false, targetDir: './out', manifest: './out/.generated.json', clean: true }
);
```

**Returns** `Promise<PopulationResponse[]>`: one result per file, then one for the manifest (with `manifest`), then one per file removed by `clean`, sorted by path.

Every file is decided before any is written or removed: with `check`, one error lists everything out of date, and an [ownership error](#errors) writes nothing.

New content is written to temporary files beside the files it is for, which are then renamed into place. So a full disk leaves every file as it was, and a file holds either its old content or its new content at any time, even if the process is killed. Files are replaced in the order given, then stale ones are removed, and the manifest is written last, so running a call that stopped halfway again finishes it. A file keeps its mode, and a symbolic link stays a link. A file that can't be replaced, such as one a container mounts by itself, is written in place instead.

## `loadAndPopulateFiles(params, options?)`

Loads files from a [config module](/packages/populate-files/guides/config-modules), and passes them to `populateFiles`. From `load-populate-files`.

```ts
import { loadAndPopulateFiles } from 'load-populate-files';

await loadAndPopulateFiles(
    { filePath: './dist/file-content.js' },
    { check: false, targetDir: './out' }
);
```

| Param             | Type     | Description                                                                                                                    |
| ----------------- | -------- | ------------------------------------------------------------------------------------------------------------------------------ |
| `params.filePath` | `string` | Required. The config module, resolved from `options.cwd`. Its default export is one `PopulateFileParams`, or an array of them. |
| `options`         | `object` | Optional. The same as [`populateFiles` options](#options).                                                                     |

**Returns** `Promise<PopulationResponse[]>`, from `populateFiles`.

**Throws** `LoadPopulateFilesError` (from `load-populate-files`, with the module's `filePath`) if the module doesn't exist, has no default export, or its default export isn't a valid config. An error the module throws while loading passes through as it is.

## Errors

`PopulateFilesCheckError` extends the abstract `PopulateFilesError`. It is thrown with `check` when files are out of date. Its `files` property lists each one, as `{ filePath, reason }`, with `reason` one of `'file-not-exist'`, `'content-changed'` or `'stale-file'`.

`PopulateFilesOwnershipError` extends the abstract `PopulateFilesError`. It is thrown when an existing file can't be overwritten (or removed by `clean`) without losing someone's edits. It is thrown with or without `check`, and `force` skips it.

| Property   | Type              | Description                |
| ---------- | ----------------- | -------------------------- |
| `filePath` | `string`          | Absolute path of the file. |
| `reason`   | `OwnershipReason` | Why, below.                |

| `reason`               | Meaning                                                                                                                                                      |
| ---------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `'edited'`             | A signed file was edited outside its manual sections, or a file doesn't match its manifest hash.                                                             |
| `'not-owned'`          | The file exists, but isn't signed (for `signed` files) or isn't listed in the manifest. It may be handwritten.                                               |
| `'malformed'`          | A signed file's token or manual section markers can't be read, or it isn't UTF-8.                                                                            |
| `'orphaned-section'`   | A signed file has a manual section with content that the new content doesn't have.                                                                           |
| `'conflicted-section'` | A signed file has a [merge conflict](/packages/populate-files/guides/signed-files#merge-conflicts) in its manual sections, which has to be resolved by hand. |

```ts
import { populateFile, PopulateFilesOwnershipError } from 'populate-files';

try {
    await populateFile(
        { filePath: 'version.ts', content: 'export {};\n', signed: true },
        { check: false }
    );
} catch (error) {
    if (error instanceof PopulateFilesOwnershipError) {
        console.error(`${error.filePath}: ${error.reason}`);
        //                                        ^?
    }
    throw error;
}
```

An existing file that can't be read for any reason other than not existing, such as `EACCES`, fails with the error from `node:fs`, rather than being treated as a new file.

Errors from [`generated-signature`](/packages/generated-signature/reference/api#errors) are passed through: `GeneratedSignatureManifestError` for an invalid manifest, or one that would have [`clean`](/packages/populate-files/guides/manifest#clean) remove a file outside of its own directory and `targetDir`, and `GeneratedSignatureCommentStyleError` for a `signed` file with no known comment syntax.
