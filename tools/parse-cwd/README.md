<div style="text-align:center">

# parse-cwd

Convert a relative path or URL to an absolute directory path.

[![npm package](https://badge.fury.io/js/parse-cwd.svg)](https://www.npmjs.com/package/parse-cwd)
[![License](https://img.shields.io/npm/l/parse-cwd.svg)](https://github.com/JacobLey/leyman/blob/main/tools/parse-cwd/LICENSE)

</div>

Functions that take a `cwd` option might be given a relative path, a file URL such as `import.meta.url`, or nothing at all. `parse-cwd` turns any of those into an absolute directory path, using the parent directory when it is given a file, and rejects if the path doesn't exist.

## Contents

- [Install](#install)
- [Example](#example)
- [Usage](#usage)
- [API](#api)
  - [parseCwd](#parsecwdcwd)

## Install

```sh
npm i parse-cwd
```

## Example

<!-- twoslash
/// <reference types="node" />
-->

```ts
import { parseCwd } from 'parse-cwd';

// process.cwd() = /path/to/cwd

await parseCwd();                              // /path/to/cwd
await parseCwd(process.cwd());                 // /path/to/cwd
await parseCwd('foo/bar/my-file.js');          // /path/to/cwd/foo/bar
await parseCwd(import.meta.url);               // /path/to/cwd/foo/bar
await parseCwd(new URL(import.meta.url));      // /path/to/cwd/foo/bar
await parseCwd({ cwd: 'foo/bar/my-file.js' }); // /path/to/cwd/foo/bar

// Rejects if the path does not exist (file or directory)
await parseCwd('does/not/exist'); // Error: Directory not found: /path/to/cwd/does/not/exist
```

## Usage

`parse-cwd` is an ESM module, for Node.js 22.12 or later. It must be `import`ed. To load from a CJS module, use dynamic import: `const { parseCwd } = await import('parse-cwd');`.

## API

### `parseCwd(cwd?)`

Resolves a path or URL to an absolute directory path and validates that it exists. When the path is an existing file, returns the file's parent directory. A path that does not exist is rejected, even if it looks like a file name and its parent directory exists. The result has no trailing slash (except for the root), whichever form the path was given in, so `'foo/'`, `'foo'` and a `file:` URL of `foo/` give the same string. A `URL` must use the `file:` scheme (any other rejects with the `TypeError` from Node.js' `fileURLToPath`). Strings starting with `file://` are treated as URLs, and any other string is a path: `'https://example.com/x'` is a relative path (a directory named `https:`), because that is a valid one. Accepts an options object with a `cwd` key for convenient pass-through of higher-level options objects.

**Parameters**

| Parameter | Type                               | Default     | Description                                                                                                                                                                                                                                                                            |
| --------- | ---------------------------------- | ----------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `cwd`     | `Directory \| { cwd?: Directory }` | `undefined` | Optional. Path, URL, or options object to resolve. Relative paths are resolved from `process.cwd()`. When omitted, `null`, or an object without `cwd` (or with `cwd: null`), returns `process.cwd()` unchanged. `Directory` is the exported type `string \| URL \| null \| undefined`. |

**Returns** `Promise<string>` — the absolute path to the resolved directory.

**Rejects** `Error` (`Directory not found: <absolute path>`, with the `stat` error as its `cause`) — if the resolved path does not exist on the filesystem (`ENOENT`, or `ENOTDIR` when part of the path is a file). Any other `stat` failure, such as permission denied, rejects with that error unchanged. A value that is neither a string nor a URL, such as a number or an array, rejects with a `TypeError`. The function is async, so it never throws synchronously.
