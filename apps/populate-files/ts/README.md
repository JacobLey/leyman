<div style="text-align:center">

# populate-files

Write generated files from code, and fail CI when a committed one is out of date.

[![npm package](https://badge.fury.io/js/populate-files.svg)](https://www.npmjs.com/package/populate-files)
[![License](https://img.shields.io/npm/l/populate-files.svg)](https://github.com/JacobLey/leyman/blob/main/apps/populate-files/ts/LICENSE)

</div>

Some files in a repo are generated, but still committed, like a JSON schema built from code or a version constant. They have to be regenerated whenever what they're built from changes, and nothing stops someone from forgetting to, or from editing the output by hand.

`populate-files` is a small library to write those files from code. You give it a file path and the content (a string, bytes, or an object written as JSON), and with `check: false` it writes the file. Missing directories are created, and a file that already has that content is left alone. Otherwise it checks: it writes nothing and fails if any file is out of date, so CI catches a file nobody regenerated.

It can also protect generated files from hand edits:

- A signed file (`signed: true`) carries a [`generated-signature`](https://www.npmjs.com/package/generated-signature) token. A hand edit outside its manual sections is refused instead of overwritten, and the manual sections are kept when the file is regenerated.
- Files that can't hold a comment, like JSON, can be recorded with their hashes in a manifest instead. The manifest also lets `clean` remove only the files an earlier run wrote.

`populateFiles()` decides every file before writing or removing any, so a refused edit or a failed check leaves all of them as they were. Each file is then replaced in one step, so it never holds half of its new content.

To keep the list of files in a separate module and run it from a CLI, use [`load-populate-files`](https://www.npmjs.com/package/load-populate-files). A [Go implementation](https://github.com/JacobLey/leyman/tree/main/apps/populate-files/go) follows the same rules.

Guides and the full reference are on the [docs site](https://jacobley.github.io/leyman/packages/populate-files/).

## Contents

- [Install](#install)
- [Example](#example)
- [Usage](#usage)
- [API](#api)
  - [populateFile](#populatefileparams-options)
  - [populateFiles](#populatefilesparams-options)
  - [Errors](#errors)
- [Signed files](#signed-files)
- [Manifest](#manifest)
- [Also See](#also-see)

## Install

```sh
npm i populate-files
```

If you come from an older version, [UPGRADING.md](https://github.com/JacobLey/leyman/blob/main/apps/populate-files/ts/UPGRADING.md) lists what changed in each major version, and what to do about it.

## Example

```ts
import { populateFile } from 'populate-files';

// Writes the JSON file
await populateFile(
    {
        filePath: './foo.json',
        content: { bar: 123 },
    },
    {
        check: false,
    }
);

// Error! File has changed!
await populateFile({
    filePath: './foo.json',
    content: { baz: 456 },
});
```

## Usage

`populate-files` is an ESM module, and requires Node.js 24 or later. It must be `import`ed. To load from a CJS module, use dynamic import: `const { populateFiles } = await import('populate-files');`.

Provide the file path and content. By default the file is checked: nothing is written, and the call fails when the file is missing or its content would change, to make sure generated files are committed and up to date. Pass `check: false` to write the file. The default is the same everywhere, so a script that writes on your machine and checks in CI says so, for example with [`ci-info`](https://www.npmjs.com/package/ci-info):

```ts
import { isCI } from 'ci-info';
import { populateFile } from 'populate-files';

await populateFile({ filePath: './foo.json', content: { bar: 123 } }, { check: isCI });
```

Missing directories are created, and a file that already has this content is not written again. Text is the same when the file only has `\r\n` line breaks where the content has `\n`, as Git checks files out on Windows with `core.autocrlf`. Bytes must match exactly. A file that is written is overwritten whatever it contains. Set `signed: true` to sign it instead, so hand edits are detected and manual sections survive regeneration (see [Signed files](#signed-files)).

## API

### `populateFile(params, options?)`

Checks that the file at `params.filePath` has the provided content, or with `check: false` writes it.

**Parameters**

| Parameter | Type              | Default | Description                              |
| --------- | ----------------- | ------- | ---------------------------------------- |
| `params`  | `object`          | —       | Required. See [params](#params) below.   |
| `options` | `PopulateOptions` | `{}`    | Optional. See [options](#options) below. |

**Returns** `Promise<PopulationResponse>`: `{ filePath, updated: false }` if the file already had this content, else `{ filePath, updated: true, reason }` with `reason` `'file-not-exist'` or `'content-changed'`. `filePath` is absolute. With `dryRun`, what would have been written.

**Throws** (rejects) a `PopulateFilesCheckError` with `check` (the default) when the file would be created or changed: `File <path> not up to date. Reason: <reason>`, followed for a changed file by its first differing line, as it would be written and as it is (`(line 3: expected "  \"b\": 2,", found "  \"b\": 3,")`). A `PopulateFilesOwnershipError` for signed or manifest-tracked files (see [Errors](#errors)).

#### `params`

| Property         | Type                                        | Default | Description                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| ---------------- | ------------------------------------------- | ------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `filePath`       | `string`                                    | —       | Required. Path to the file to write (and check for existing content).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| `content`        | `string \| object \| Uint8Array \| Promise` | —       | Required. Data to write. Strings and `Uint8Array` (like Buffers) are written literally. An object is written as JSON indented by 2 spaces with a trailing newline, then formatted with the project's Biome or Prettier config (found from `cwd`) if either is installed, as a file of that name when it ends in `.json`, so the file is readable and the same on every machine either way. It is a `TypeError` if JSON would lose part of the object, such as a `Map` or `NaN`: see [Object content](#object-content). A `Promise` may be provided that resolves to one of these types. Must be a string (or a `Promise` of one) when `signed`. |
| `signed`         | `boolean`                                   | `false` | If `true`, sign the file and keep its manual sections. See [Signed files](#signed-files).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| `manifestInputs` | `Record<string, string>`                    | —       | Hashes of what produced the file, recorded in its manifest entry. A `TypeError` without the `manifest` option. See [Manifest](#manifest).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |

##### Object content

An object is written as `JSON.stringify` writes it. An object with a `toJSON` method, such as a `Date`, is written as what that returns, an instance of a class as its fields, and a property that is `undefined` is left out.

`JSON.stringify` also has values it drops or replaces without an error. Those reject with a `TypeError` that names the file and where the value is, such as `content.servers[1].port`, so that a file never holds less than you passed:

- `NaN` and `Infinity`, and `undefined` in an array, which would be `null`
- a `Map`, `Set`, `Error` or typed array, whose contents aren't JSON
- any other instance of a class with no properties of its own, which would be `{}`, such as a `Blob`, a `RegExp` or a promise that wasn't awaited
- functions, symbols and bigints

Convert the value first (a `Map` with `Object.fromEntries(map)`, say). To write what `JSON.stringify` makes of it regardless, pass its result as the content.

#### `options`

Typed as `PopulateOptions`.

| Property              | Type            | Default                          | Description                                                                                                                                                                                                                                                                                                       |
| --------------------- | --------------- | -------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `check`               | `boolean`       | `true`, or `false` with `dryRun` | If `true`, writes nothing, and fails if the file is missing or its content would change. Only `false` writes files.                                                                                                                                                                                               |
| `unsafeCheckInCi`     | `boolean`       | `false`                          | If `true`, checks in CI, as [`ci-info`](https://www.npmjs.com/package/ci-info) detects it, and writes anywhere else. Throws a `TypeError` when `check` is given too. It is `unsafe` because what the same call does then depends on where it runs.                                                                |
| `dryRun`              | `boolean`       | `false`                          | If `true`, writes nothing and doesn't fail on files that are out of date, so the result says what would be written. With `check: true` it still fails.                                                                                                                                                            |
| `cwd`                 | `string \| URL` | `process.cwd()`                  | Used as the current working directory when `params.filePath` is a relative path, and where the formatter config for object `content` and the manifest is found from. A path must be an existing directory.                                                                                                        |
| `targetDir`           | `string`        | `'.'`                            | Directory used to resolve relative `filePath`s in params. Resolved relative to `cwd`.                                                                                                                                                                                                                             |
| `clean`               | `boolean`       | `false`                          | Only for `populateFiles`, and a `TypeError` with `populateFile`. If `true`, removes the files the previous `manifest` lists that are not in the provided params (see [Manifest](#manifest)). In `check` mode, fails instead of removing. Without a `manifest`, throws a `TypeError` unless `unsafeCleanUnlisted`. |
| `unsafeCleanUnlisted` | `boolean`       | `false`                          | Only for `populateFiles`, with `clean` and no `manifest`. If `true`, `clean` removes every file in `targetDir` that is not in the provided params, hand-written or not, so only use it on a directory that holds nothing else. Throws a `TypeError` without `clean` or with a `manifest`.                         |
| `force`               | `boolean`       | `false`                          | Applies to `signed` files and the `manifest`. If `true`, overwrites files that were edited (outside manual sections), are not signed or not listed, or are malformed, and drops orphaned and conflicted manual sections. Use it once when starting to sign an existing file.                                      |
| `manifest`            | `string`        | —                                | Path of a manifest file (relative to `cwd`) recording the generated files. See [Manifest](#manifest).                                                                                                                                                                                                             |

---

### `populateFiles(params, options?)`

Checks multiple files in parallel, or with `check: false` writes them. Each `filePath` must be unique: two that resolve to the same path, or to the `manifest`, reject with a `TypeError`. So do `clean` without a `manifest` (unless `unsafeCleanUnlisted`), `manifestInputs` without one, and `check` together with `unsafeCheckInCi`.

**Parameters**

| Parameter | Type                            | Default | Description                                                                  |
| --------- | ------------------------------- | ------- | ---------------------------------------------------------------------------- |
| `params`  | `readonly PopulateFileParams[]` | —       | Required. A list of [populateFile params](#params), with unique `filePath`s. |
| `options` | `PopulateOptions`               | `{}`    | Optional. Same as [populateFile options](#options).                          |

**Returns** `Promise<PopulationResponse[]>`: one result per file, then one for the manifest (with `manifest`), then one per file removed by `clean` (`reason: 'stale-file'`), sorted by path.

Every file is decided before any is written or removed: with `check`, one `PopulateFilesCheckError` reports everything out of date, and a `PopulateFilesOwnershipError` writes nothing.

New content is written to temporary files beside the files it is for, which are then renamed into place. So a full disk leaves every file as it was, and a file holds either its old content or its new content at any time, even if the process is killed. Files are replaced in the order given, then stale ones are removed, and the manifest is written last, so running a call that stopped halfway again finishes it. A file keeps its mode, and a symbolic link stays a link. A file that can't be replaced, such as one a container mounts by itself, is written in place instead.

---

### Errors

Both errors are exported (`import { PopulateFilesCheckError, PopulateFilesOwnershipError } from 'populate-files'`) and extend the abstract `PopulateFilesError`.

`PopulateFilesCheckError` is thrown with `check` when files are out of date. When `check` was only the default, its message ends with how to write them: ``Pass `check: false` to write the changes.`` Its `files` property lists each one, with its `filePath` and a `reason`: `'file-not-exist'`, `'content-changed'` or `'stale-file'`. A changed file also has a `difference` string, such as `line 3: expected "  \"b\": 2,", found "  \"b\": 3,"`: the number of the first line that differs, and that line as it would be written and as it is, each quoted as JSON (so whitespace shows) and cut to 60 characters around the first that differs.

`PopulateFilesOwnershipError` is thrown when an existing `signed` file, or with a `manifest` an unsigned one, can't be overwritten (or, with `clean`, removed) without `force`. Its `filePath` property is the file, and `reason` is one of:

| `reason`               | Meaning                                                                                                        |
| ---------------------- | -------------------------------------------------------------------------------------------------------------- |
| `'edited'`             | The file was edited outside its manual sections (or, with a `manifest`, doesn't match its hash).               |
| `'not-owned'`          | The file exists but is not signed (or, with a `manifest`, not listed in it), so nothing marks it as generated. |
| `'malformed'`          | The file's signature or manual section markers can't be read, or it isn't UTF-8.                               |
| `'orphaned-section'`   | The file has a manual section with content that the new content no longer has.                                 |
| `'conflicted-section'` | The file has a [merge conflict](#merge-conflicts) in its manual sections, which has to be resolved by hand.    |

These are thrown with or without `check`, so CI also fails on hand-edited files. An existing file that can't be read for any reason other than not existing (e.g. `EACCES`) fails with the error from `node:fs`. An invalid manifest throws `GeneratedSignatureManifestError`, and a `signed` file with no known comment syntax (e.g. a new `.json` file) throws `GeneratedSignatureCommentStyleError`, both from [`generated-signature`](https://www.npmjs.com/package/generated-signature). Signed content that isn't a string rejects with a `TypeError` (a type error in TypeScript), and so does an [object](#object-content) that JSON would lose part of.

## Signed files

With `signed: true`, the file gets a [`generated-signature`](https://www.npmjs.com/package/generated-signature) token, and parts of it can be left for people to edit:

```ts
import { manualSection } from 'generated-signature';
import { populateFile } from 'populate-files';

await populateFile(
    {
        filePath: './config.ts',
        content: `export const generated = true;
${manualSection({ id: 'overrides', body: 'export const timeout = 1000;', filePath: './config.ts' })}
`,
        signed: true,
    },
    { check: false }
);
```

On each write:

1. If the file exists, it must have a valid signature (unless `force`). A file edited outside a manual section, or one that was never signed, fails with a [`PopulateFilesOwnershipError`](#errors), so the edits aren't lost. One with [merge conflicts](#merge-conflicts) between signed versions is fine.
2. Each manual section's content is taken from the existing file, matched by id. A section the new content no longer has fails the write if it has content, unless `force`.
3. The result is signed. A signature line is inserted at the top, using the file's comment syntax, unless the content already contains a token (for example, from `signatureToken()` in a generator's own header).

`check` compares the result, so a file whose manual sections were edited is still up to date. Files without comments, like JSON, can't be signed, so use a [manifest](#manifest) for them instead.

### Merge conflicts

When a merge or a rebase leaves conflicts in a signed file, resolve the files it is generated from, generate it again, then `git add` it. There is no need to resolve the signed file itself, or to pass `force`:

- Conflicts outside its manual sections go away, since that text is written again.
- A manual section is kept when it is the same on both sides, or only one side has it.
- A manual section that differs between the sides fails with reason `'conflicted-section'`, and writes nothing. Resolve the conflict in that section only, and run it again. Passing `force` instead would discard what both sides wrote in it.

Both sides must be signed. When one isn't, such as a handwritten file that another branch started generating, it is refused, with reason `'edited'`, or `'malformed'` when Git also shows the common ancestor (the `diff3` and `zdiff3` styles).

If you already resolved the whole file by hand, its signature may no longer match, which also fails with reason `'edited'`. Then pass `force` once: with no conflicts left, it keeps your manual sections.

Text outside the manual sections belongs to the generator, so an edit there doesn't survive the conflict. Checking files on every branch finds such an edit before it is merged.

A [manifest](#manifest), and the unsigned files it lists, are generated again too. Without a manifest, an unsigned file is always overwritten.

## Manifest

With `manifest: './generated.json'`, a run records every file it writes in a [`generated-signature` manifest](https://www.npmjs.com/package/generated-signature#manifest), with a hash for each unsigned file and `signature: "inline"` for each `signed` one.

<!-- twoslash
import { populateFiles } from 'populate-files';
declare const schema: string;
declare const types: string;
-->
```ts
await populateFiles(
    [
        { filePath: 'schema.json', content: schema },
        { filePath: 'types.ts', content: types, signed: true },
    ],
    { check: false, targetDir: './out', manifest: './out/generated.json', clean: true }
);
```

- Edits are detected for any file type. An unsigned file that exists but doesn't match its hash fails with `edited`, and one the manifest doesn't list fails with `not-owned`, unless `force`. A file that already has exactly the content being written is fine, so adding a manifest to existing output needs no `force`. Signed files are still checked by their own token.
- `clean` only removes files the manifest lists. Files the previous manifest lists that this run doesn't write are removed (failing with `edited` if they were changed, unless `force`). Nothing else in `targetDir` is touched, so the output can share a directory with other files. If one of those files is outside of both the manifest's directory and `targetDir` (or a link leads out to it), it fails with a `GeneratedSignatureManifestError` that names the entry, even with `force`, and removes nothing: a manifest can be changed by a merge or a pull request, so it isn't trusted to point anywhere. If the file was generated, remove it and its entry by hand.
- The manifest is a generated file too, and it lists exactly this run's files. `check` fails if it would change, and `dryRun` doesn't write it. `populateFile` updates only its own file's entry, keeping the others. Calls writing the same manifest must not run concurrently, so write those files in one `populateFiles` call instead.
- Paths are recorded exactly as given, relative to the manifest, with no Unicode normalization. Files named with a decomposed `é` and a precomposed `é` are two files on Linux, so they get two entries. Git on macOS commits names precomposed anyway, and normalizing would rewrite manifests that are already written. A manifest that lists one file by two paths, like `a.json` and `./a.json`, can only come from a hand edit, so it throws `GeneratedSignatureManifestError` naming both.
- After a merge or a rebase, a manifest with conflicts is generated again, without `force`. An unsigned file that both sides list with different hashes is overwritten, whatever Git made of the two. Otherwise it must match its hash, as always: a handwritten file that only the other branch lists fails with `edited`. Any file that `populateFile` _isn't_ writing, and both sides don't list the same, is recorded as out of date (as generated, but without its `manifestInputs`), so generate that one too, in any order.
- `manifestInputs` on a file records hashes of what produced it (such as source files and the generator's version), so a generator can tell its output is up to date without regenerating.

## Also See

- [`load-populate-files`](https://www.npmjs.com/package/load-populate-files) — loads file configs from a separate module and calls `populateFiles` for you
- [`generated-signature`](https://www.npmjs.com/package/generated-signature) — the signature and manual section format used by `signed` files
- [`format-file`](https://www.npmjs.com/package/format-file) — used internally to pretty-print stringified file content
- [`parse-cwd`](https://www.npmjs.com/package/parse-cwd) — used internally to interpret the `cwd` option
