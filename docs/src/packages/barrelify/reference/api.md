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

| Flag                   | Type       | Default                                 | Description                                                                                                                                                                                                                     |
| ---------------------- | ---------- | --------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `--write`              | `boolean`  | `false`                                 | Write the barrels. Without it, nothing is written, and the command prints the barrels that are out of date and fails if there are any.                                                                                          |
| `--check`, `--ci`      | `boolean`  | `true`, unless `--write` or `--dry-run` | Don't write, and fail if any barrel is out of date. `--no-check` and `--no-ci` are the same as `--write`. Fails together with `--write`.                                                                                        |
| `--unsafe-check-in-ci` | `boolean`  | `false`                                 | Check in CI, as [ci-info](https://www.npmjs.com/package/ci-info) detects it, and write anywhere else. Fails together with any of the flags above. See [Upgrading to 3.0](/packages/barrelify/getting-started#upgrading-to-3-0). |
| `--dry-run`            | `boolean`  | `false`                                 | Don't write files. Print the barrels that would change, and don't fail on them, unless `--check` is given.                                                                                                                      |
| `--cwd`                | `string`   | `.`                                     | Directory to search for index files, recursively. Fails if it doesn't exist, or is passed twice.                                                                                                                                |
| `--ignore`             | `string[]` | —                                       | Globs of index files to skip (not rewritten), relative to `--cwd`. Files they match are still exported.                                                                                                                         |
| `--exclude`            | `string[]` | —                                       | Globs of files to leave out of barrels (not exported), relative to `--cwd`.                                                                                                                                                     |
| `--unsafe-allow-none`  | `boolean`  | `false`                                 | Pass when there is no barrel, for a script that runs in every package. Otherwise that fails.                                                                                                                                    |
| `--help`               |            |                                         | Print usage.                                                                                                                                                                                                                    |
| `--version`            |            |                                         | Print the installed version.                                                                                                                                                                                                    |

```sh
barrelify                                    # fail if any barrel is out of date
barrelify --write                            # write them
barrelify --write --cwd ./src                # only barrels in ./src
barrelify --dry-run                          # list barrels that would change
barrelify --write --ignore '**/generated/**' # skip generated directories
barrelify --write --exclude '**/*.test.tsx'  # don't export test files
```

In both `--ignore` and `--exclude`, `\` is a path separator on every platform rather than an escape, so match a directory like `[id]` with `?id?/**`.

## `barrelify(options?)`

Checks every `// AUTO-BARREL` index file, or with `check: false` rewrites them, like the CLI.

Barrelify is ESM only. From CommonJS, load it with a dynamic import: `const { barrelify } = await import('barrelify');`.

| Option            | Type                | Default                          | Description                                                                                                                               |
| ----------------- | ------------------- | -------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------- |
| `cwd`             | `string \| URL`     | `process.cwd()`                  | Directory to search for index files, recursively.                                                                                         |
| `check`           | `boolean`           | `true`, or `false` with `dryRun` | Write nothing, and reject if any barrel is out of date. Only `false` writes them.                                                         |
| `unsafeCheckInCi` | `boolean`           | `false`                          | Check in CI and write anywhere else, as `--unsafe-check-in-ci`. Rejects with a `TypeError` when `check` is given too.                     |
| `dryRun`          | `boolean`           | `false`                          | Write nothing, and return the barrels that would change instead of rejecting. With `check: true` it still rejects.                        |
| `ignore`          | `readonly string[]` | `[]`                             | Globs of index files to skip (not rewritten), relative to `cwd`. Files they match are still exported.                                     |
| `exclude`         | `readonly string[]` | `[]`                             | Globs of files to leave out of barrels (not exported), relative to `cwd`. A matched subdirectory index file leaves that subdirectory out. |
| `unsafeAllowNone` | `boolean`           | `false`                          | Return an empty array when there is no barrel, instead of rejecting.                                                                      |

**Returns** `Promise<string[]>`: the absolute paths of the barrels that changed, or would change with `dryRun`, sorted by UTF-16 code unit.

**Throws** (rejects) a `BarrelifyCheckError` with `check` (the default) if any barrel is out of date, with their absolute paths in `files`, and a `BarrelifyNoBarrelsError` if there is no barrel, unless `unsafeAllowNone` is set. Both extend the abstract `BarrelifyError`, and all three are exported. Also throws if `cwd` doesn't exist, the nearest `package.json` of a barrel is malformed, an index file has a marker that isn't exactly `// AUTO-BARREL` or `// AUTO-BARREL subdirectories`, or isn't its first line, or a barrel has [a line that barrelify doesn't write](/packages/barrelify/getting-started#generate-barrels). No barrel is written then.

```ts
import { barrelify } from 'barrelify';

const changed = await barrelify({ check: false, cwd: './src', ignore: ['**/generated/**'] });
//    ^?
```

To check barrels from code, leave `check` out:

```ts
import { barrelify, BarrelifyCheckError } from 'barrelify';

try {
    await barrelify();
} catch (error) {
    if (error instanceof BarrelifyCheckError) {
        console.error(`Barrels out of date:\n${error.files.join('\n')}`);
    }
    throw error;
}
```
