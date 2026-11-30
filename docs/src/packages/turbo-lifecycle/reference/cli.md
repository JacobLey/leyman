---
description: The turbo-lifecycle command line, its flags, the explain command, and the errors it reports.
---

# CLI

The package installs a `turbo-lifecycle` command. It reads `lifecycle.json`, writes the lifecycle tasks into the root `turbo.json`, and rewrites the `dependsOn` of tasks there and in each package's `turbo.json`.

```sh
npx turbo-lifecycle [--config-file lifecycle.json] [--cwd .] [--check] [--dry-run]
```

| Flag              | Type      | Default          | Description                                                                                |
| ----------------- | --------- | ---------------- | ------------------------------------------------------------------------------------------ |
| `--config-file`   | `string`  | `lifecycle.json` | Config file with `stages` and `bindings`, relative to `--cwd`.                             |
| `--cwd`           | `string`  | `.`              | The workspace root, where `turbo.json` is. A package directory is an error.                |
| `--check`, `--ci` | `boolean` | `true` in CI     | Write nothing, and fail listing the files that are out of date. `--no-check` writes in CI. |
| `--dry-run`       | `boolean` | `false`          | Print which files would change, and write nothing.                                         |

CI is detected with [ci-info](https://www.npmjs.com/package/ci-info).

It prints each file it updates (`Updating turbo.json`), or would update with `--dry-run`. Every file is read and checked before any is written, and if writing or formatting one fails, every file written is restored, so an error leaves the workspace as it was.

## `explain`

Prints what runs, in which order, for the stages of a package: each stage after the stages it depends on, its hooks, and the bound tasks the package runs in each. A `^` dependency lists the upstream packages it runs, and `also after` lists a bound task's other dependencies (`task` in the same package, `pkg#task` in another).

```sh
npx turbo-lifecycle explain <package> [stage]
```

```sh
npx turbo-lifecycle explain web       # every stage
npx turbo-lifecycle explain web test  # test, and the stages it runs after
```

For a package `b` that depends on `a`, has no `codegen` script, and whose `turbo.json` makes `unit` also wait for `^compile`, with `lint` set to run after `codegen` in the root `turbo.json`:

```
b

1. check
   check:lint
     lint (also after: codegen)

2. build
   after: ^build (a)
   build:pre (nothing bound)
   build:run
     compile

3. test
   after: build
   test:run
     unit (also after: a#compile)

4. verify
   after: check; test
```

| Argument        | Description                                                         |
| --------------- | ------------------------------------------------------------------- |
| `package`       | Required. Name of the package, as `turbo ls` lists it.              |
| `stage`         | Only this stage, and the stages it runs after.                      |
| `--config-file` | Config file with `stages` and `bindings`. Default `lifecycle.json`. |
| `--cwd`         | The workspace root. Default `.`.                                    |

It reports what Turborepo will run, because it reads Turborepo's own dry run of the stages (`turbo run <stages> --filter=<package> --dry=json`), after every package `turbo.json` is merged. A bound task the package has no script for runs nothing, so it is left out, and a hook with no task left says `(nothing bound)`.

`turbo.json` must be up to date with `lifecycle.json`, since Turborepo runs what the files say: otherwise `explain` fails with the same message as `--check`. An unknown package or stage fails too, with exit code 1.

## Errors

turbo-lifecycle exits with code 1, and prints a message naming the file and what to change, when:

- `lifecycle.json` is missing, isn't JSON, or doesn't match the [schema](/packages/turbo-lifecycle/reference/configuration);
- its stages and bindings can't work together, such as a binding to a hook that doesn't exist;
- a stage, hook or binding has `#` or `^` in its name, which Turborepo reads as a package or dependency;
- a root task has the name of a stage or hook, as `build` or `web#build:pre`;
- a package `turbo.json` defines a stage or hook task;
- a root task with fields turbo-lifecycle doesn't write has a `description` starting with `turbo-lifecycle:`, the marker of generated tasks;
- a stage depends on a stale task, one turbo-lifecycle generated before but no longer does;
- `--cwd` doesn't exist, or isn't the workspace root: its `turbo.json` has `extends`, so it is a package's;
- there is no root `turbo.json`, a directory has both `turbo.json` and `turbo.jsonc`, or a file can't be read (a directory, or no permission);
- `turbo` isn't installed in the workspace root, or `turbo ls` fails, which prints Turborepo's own error, or prints output turbo-lifecycle doesn't recognize;
- the formatter fails on a file it wrote, which prints the formatter's own message.

With `--check`, files out of date are an error too:

```
These files are out of date with lifecycle.json. Run turbo-lifecycle to update them:
  turbo.json
  packages/web/turbo.json
```
