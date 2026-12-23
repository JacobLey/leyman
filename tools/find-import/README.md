<div style="text-align:center">

# find-import

Find and load the first matching JS/JSON file by searching parent directories.

[![npm package](https://badge.fury.io/js/find-import.svg)](https://www.npmjs.com/package/find-import)
[![License](https://img.shields.io/npm/l/find-import.svg)](https://github.com/JacobLey/leyman/blob/main/tools/find-import/LICENSE)

</div>

Finding a config file usually means checking the current directory, then its parent, and so on up to `/`, and then loading whatever was found. `find-import` searches each directory for the first of a list of file names and loads it, parsing JSON and importing `.js`, `.cjs` and `.mjs` files. It returns the file's path along with its content. By default the closest match wins, and with `direction: 'down'` the top-most one does instead.

## Contents

- [Install](#install)
- [Example](#example)
- [Usage](#usage)
- [API](#api)
  - [findImport](#findimportfilenames-options)
- [Also See](#also-see)

## Install

```sh
npm i find-import
```

## Example

Given file structure:

```
/
└─┬ root
  ├── my-file.cjs // module.exports = { abc: 123 }
  └─┬ my-package
    └── my-file.json // { "foo": "bar" }
```

```ts
// cwd = /root/my-package
import { findImport } from 'find-import';

// Searches upward from cwd — finds closest match first
const found = await findImport(['my-file.cjs', 'my-file.json']);
found?.content;  // { foo: 'bar' } (JSON is the parsed value)
found?.filePath; // /root/my-package/my-file.json

// Search downward — finds top-most match first
const fromTop = await findImport(['my-file.cjs', 'my-file.json'], { direction: 'down' });
fromTop?.content;  // the module namespace: { default: { abc: 123 }, ... }
fromTop?.filePath; // /root/my-file.cjs

// Limit search to a subtree
const scoped = await findImport(['my-file.cjs', 'my-file.json'], {
    direction: 'down',
    startAt: '/root/my-package',
});
scoped?.filePath; // /root/my-package/my-file.json
```

## Usage

`find-import` is an ESM module, for Node.js 22.12 or later. It must be `import`ed. To load from a CJS module, use dynamic import: `const { findImport } = await import('find-import');`.

Supports `.json`, `.cjs`, `.mjs`, and `.js` files. `content` is the parsed value for `.json`, and the module namespace object for the others, so a CommonJS `module.exports` is under `.default`.

A `.json` file is read from disk and parsed on every call, so a later call sees an edit to it, and each call gets an object of its own. JS files are loaded with `import()`, which Node.js caches for the life of the process: a module is evaluated only once, a later call doesn't see an edit to it, and every call gets the same module namespace (and the same exported objects).

## API

### `findImport(fileNames, options?)`

Searches directories for the first matching file from `fileNames` and loads it. By default searches upward from `cwd` to the root (of its drive, on Windows), returning the closest (deepest) match. Returns `null` if no file is found.

Only missing files are skipped. If a matching file exists but fails to load, such as invalid JSON or a module that throws, `findImport` rejects with `Failed to load <path>` (the original error as its `cause`), rather than moving on to another directory.

`content` is typed `unknown`, so narrow it or cast it before use. For JS files it is the result of a dynamic `import()`; to get the intended default export, pass it to [`default-import`](https://www.npmjs.com/package/default-import).

**Parameters**

| Parameter           | Type                          | Default         | Description                                                                                                                                                   |
| ------------------- | ----------------------------- | --------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `fileNames`         | `string \| readonly string[]` | —               | Required. One or more file names to search for in each directory.                                                                                             |
| `options`           | `object`                      | `{}`            | Optional. Search configuration.                                                                                                                               |
| `options.cwd`       | `string \| URL`               | `process.cwd()` | Bottom-most directory to begin the search from. Relative paths resolve from `process.cwd()`. Rejects with `Directory not found: <path>` if it does not exist. |
| `options.direction` | `'up' \| 'down'`              | `'up'`          | `'up'` searches from `cwd` toward `/` (returns deepest match); `'down'` reverses the order (returns top-most match).                                          |
| `options.startAt`   | `string \| URL`               | root of `cwd`   | Top-most directory that bounds the search. Resolved like `cwd`. When `cwd` is not inside it, also with symbolic links resolved, the result is `null`.         |

**Returns** `Promise<{ filePath: string; content: unknown } | null>` — the absolute path and loaded content of the first matching file, or `null` if none is found.

## Also See

- [`default-import`](https://www.npmjs.com/package/default-import) — extracts the correct default export from a CJS/ESM import, useful when handling `content` from `findImport`
- [`parse-cwd`](https://www.npmjs.com/package/parse-cwd) — resolves the `cwd` and `startAt` options used by `findImport`
