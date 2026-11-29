---
description: The turbo-lifecycle command line, its flags, and the errors it reports.
---

# CLI

The package installs a `turbo-lifecycle` command. It reads `lifecycle.json`, writes the lifecycle tasks into the root `turbo.json`, and rewrites the `dependsOn` of tasks there and in each package's `turbo.json`.

```sh
npx turbo-lifecycle [--config-file lifecycle.json] [--cwd .] [--check] [--dry-run]
```

| Flag              | Type      | Default          | Description                                                                                |
| ----------------- | --------- | ---------------- | ------------------------------------------------------------------------------------------ |
| `--config-file`   | `string`  | `lifecycle.json` | Config file with `stages` and `bindings`, relative to `--cwd`.                             |
| `--cwd`           | `string`  | `.`              | The workspace root, where `turbo.json` is.                                                 |
| `--check`, `--ci` | `boolean` | `true` in CI     | Write nothing, and fail listing the files that are out of date. `--no-check` writes in CI. |
| `--dry-run`       | `boolean` | `false`          | Print which files would change, and write nothing.                                         |

CI is detected with [ci-info](https://www.npmjs.com/package/ci-info).

It prints each file it updates (`Updating turbo.json`), or would update with `--dry-run`. Every file is read and checked before any is written, so an error leaves the workspace as it was.

## Errors

turbo-lifecycle exits with code 1, and prints a message naming the file and what to change, when:

- `lifecycle.json` is missing, isn't JSON, or doesn't match the [schema](/packages/turbo-lifecycle/reference/configuration);
- its stages and bindings can't work together, such as a binding to a hook that doesn't exist;
- a root task has the name of a stage or hook, as `build` or `web#build:pre`;
- a package `turbo.json` defines a stage or hook task;
- a stage depends on a stale task, one turbo-lifecycle generated before but no longer does;
- there is no root `turbo.json`, or a directory has both `turbo.json` and `turbo.jsonc`;
- `turbo` isn't installed in the workspace root, or `turbo ls` fails, which prints Turborepo's own error.

With `--check`, files out of date are an error too:

```
These files are out of date with lifecycle.json. Run turbo-lifecycle to update them:
  turbo.json
  packages/web/turbo.json
```
