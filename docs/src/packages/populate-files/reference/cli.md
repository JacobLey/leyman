---
description: The load-populate-files CLI and its flags.
---

# CLI

```sh
load-populate-files --file-path <module> [options]
```

Installed by [`load-populate-files`](/packages/populate-files/guides/config-modules). Loads the files from a config module, and checks them, or with `--write` writes them, with [`populateFiles`](/packages/populate-files/reference/api#populatefiles-params-options).

| Flag                      | Type      | Default                                 | Description                                                                                                                                                                                                                          |
| ------------------------- | --------- | --------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `--file-path`             | `string`  | —                                       | Required. The config module, relative to `--cwd`.                                                                                                                                                                                    |
| `--cwd`                   | `string`  | `.`                                     | Directory that every other path is resolved from.                                                                                                                                                                                    |
| `--target-dir`, `-t`      | `string`  | `.`                                     | Directory that the config's `filePath`s are resolved from, relative to `--cwd`.                                                                                                                                                      |
| `--write`                 | `boolean` | `false`                                 | Write the files. Without it, nothing is written, and the command fails if any file would be created, changed or removed.                                                                                                             |
| `--check`, `--ci`         | `boolean` | `true`, unless `--write` or `--dry-run` | Don't write, and fail if any file is out of date. `--no-check` and `--no-ci` are the same as `--write`. Fails together with `--write`.                                                                                               |
| `--unsafe-check-in-ci`    | `boolean` | `false`                                 | Check in CI, as [ci-info](https://www.npmjs.com/package/ci-info) detects it, and write anywhere else. Fails together with any of the flags above. See [Upgrading to 3.0](/packages/populate-files/getting-started#upgrading-to-3-0). |
| `--dry-run`               | `boolean` | `false`                                 | Don't write files, and don't fail on any that are out of date, unless `--check` is given.                                                                                                                                            |
| `--clean`                 | `boolean` | `false`                                 | Remove files the `--manifest` listed that are no longer generated, and fail without one. Without `--write`, fail instead of removing. See [Clean](/packages/populate-files/guides/manifest#clean).                                   |
| `--unsafe-clean-unlisted` | `boolean` | `false`                                 | With `--clean` and no `--manifest`, remove every file in `--target-dir` that is not generated, hand-written or not.                                                                                                                  |
| `--force`                 | `boolean` | `false`                                 | Overwrite or remove files despite an [ownership error](/packages/populate-files/reference/api#errors).                                                                                                                               |
| `--manifest`              | `string`  | —                                       | Path of a [manifest](/packages/populate-files/guides/manifest) recording the generated files, relative to `--cwd`.                                                                                                                   |
| `--help`                  |           |                                         | Print usage.                                                                                                                                                                                                                         |
| `--version`               |           |                                         | Print the installed version.                                                                                                                                                                                                         |

```sh
load-populate-files --file-path ./dist/file-content.js -t ./out                # fail if out of date
load-populate-files --file-path ./dist/file-content.js -t ./out --write        # write
load-populate-files --file-path ./dist/file-content.js -t ./out --write \
    --manifest ./out/.generated.json --clean                                   # and remove stale files
load-populate-files --file-path ./dist/file-content.js -t ./out --write --force  # discard hand edits
```

For one command that writes on your machine and checks in CI, such as an npm script, add `--write` only when `CI` is empty. In a POSIX shell:

```sh
load-populate-files --file-path ./dist/file-content.js -t ./out $(test -n "$CI" || echo --write)
```

The command exits with code 1 if anything fails. A failure caused by the config module or the files, such as a `LoadPopulateFilesError` or an ownership error, prints what to do and the error behind it, without a stack trace. A failed check lists the files that are out of date, and ends with how to write them. Any other error, including one the config module throws, prints its stack trace.
