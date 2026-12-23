---
description: The barrelify CLI, its flags, and the barrelify() function.
---

# API

## CLI

```sh
barrelify [options]
barrel [options]
```

`barrel` and `barrelify` are the same command.

| Flag        | Type       | Default                         | Description                                                                                             |
| ----------- | ---------- | ------------------------------- | ------------------------------------------------------------------------------------------------------- |
| `--ci`      | `boolean`  | `true` in CI, `false` otherwise | Don't write files. Print the barrels that are out of date, and exit with an error if there are any.     |
| `--dry-run` | `boolean`  | `false`                         | Don't write files. Print the barrels that would change.                                                 |
| `--cwd`     | `string`   | `.`                             | Directory to search for index files, recursively.                                                       |
| `--ignore`  | `string[]` | —                               | Globs of index files to skip (not rewritten), relative to `--cwd`. Files they match are still exported. |
| `--exclude` | `string[]` | —                               | Globs of files to leave out of barrels (not exported), relative to `--cwd`.                             |
| `--help`    |            |                                 | Print usage.                                                                                            |
| `--version` |            |                                 | Print the installed version.                                                                            |

`--check` is an alias of `--ci`. Pass `--no-ci` to write barrels in CI.

```sh
barrelify --ci                       # fail if any barrel is out of date
barrelify --cwd ./src                # only barrels in ./src
barrelify --dry-run                  # list barrels that would change
barrelify --ignore '**/generated/**' # skip generated directories
barrelify --exclude '**/*.test.tsx'  # don't export test files
```

In both `--ignore` and `--exclude`, `\` is a path separator on every platform rather than an escape, so match a directory like `[id]` with `?id?/**`.

## `barrelify(options?)`

Rewrites every `// AUTO-BARREL` index file, like the CLI.

Barrelify is ESM only. From CommonJS, load it with a dynamic import: `const { barrelify } = await import('barrelify');`.

| Option    | Type                | Default         | Description                                                                                                                               |
| --------- | ------------------- | --------------- | ----------------------------------------------------------------------------------------------------------------------------------------- |
| `cwd`     | `string \| URL`     | `process.cwd()` | Directory to search for index files, recursively.                                                                                         |
| `dryRun`  | `boolean`           | `false`         | Compute every barrel, but don't write any.                                                                                                |
| `ignore`  | `readonly string[]` | `[]`            | Globs of index files to skip (not rewritten), relative to `cwd`. Files they match are still exported.                                     |
| `exclude` | `readonly string[]` | `[]`            | Globs of files to leave out of barrels (not exported), relative to `cwd`. A matched subdirectory index file leaves that subdirectory out. |

**Returns** `Promise<string[]>`: the absolute paths of the barrels that changed, or would change with `dryRun`, sorted by UTF-16 code unit.

**Throws** (rejects) if `cwd` doesn't exist, the nearest `package.json` of a barrel is malformed, or the first line of an index file starts with `// AUTO-BARREL` but isn't exactly that or `// AUTO-BARREL subdirectories`. No barrel is written then.

```ts
import { barrelify } from 'barrelify';

const changed = await barrelify({ cwd: './src', ignore: ['**/generated/**'] });
//    ^?
```

There is no `ci` option. To check barrels from code, use `dryRun` and fail when anything would change:

```ts
import { barrelify } from 'barrelify';

const stale = await barrelify({ dryRun: true });
if (stale.length > 0) {
    throw new Error(`Barrels out of date:\n${stale.join('\n')}`);
}
```
