<div style="text-align:center">

# turbo-lifecycle

Derives every `dependsOn` in a Turborepo `turbo.json` from declared lifecycle stages (build, test, …) and the tasks bound to them.

[![npm package](https://badge.fury.io/js/turbo-lifecycle.svg)](https://www.npmjs.com/package/turbo-lifecycle)
[![License](https://img.shields.io/npm/l/turbo-lifecycle.svg)](https://github.com/JacobLey/leyman/blob/main/apps/turbo-lifecycle/LICENSE)

</div>

A Turborepo workspace runs many small tasks per package, such as codegen, compiling, linting and tests. [Turborepo](https://turborepo.dev/) orders them with each task's `dependsOn` in `turbo.json`. Written by hand, every task has to list the tasks that come before it, so adding a step in the middle (codegen before the compiler, say) means finding and editing every task that should now wait for it, in the root `turbo.json` and in any package that overrides it.

Ideally you would declare the high-level stages once, like a `build` stage with hooks `pre` and `run`, and a `test` stage that runs after `build`. Then each task is bound to a hook (`codegen` to `build:pre`, `compile` to `build:run`), and the `dependsOn` lists follow from that.

`turbo-lifecycle` is a command line tool that does this for Turborepo. It reads the stages and bindings from `lifecycle.json`, and writes them into `turbo.json` as ordinary tasks: one per stage and hook, each depending on the one before it and on the tasks bound to it. `turbo run build` then runs whatever building means for each package, in order. Adding a step is one new binding.

The result is a plain `turbo.json` that you commit. Edits change only the entries they need to, so comments and layout elsewhere stay as they were, and without `--write` it only checks, so CI fails when the file is out of date. A package `turbo.json` that overrides a bound task's `dependsOn` gets its hook added too. If you stop using the tool, `turbo.json` keeps working as it is. `turbo-lifecycle explain <package>` prints the order Turborepo runs a package's stages and bound tasks in.

It is the Turborepo counterpart of [`nx-lifecycle`](https://www.npmjs.com/package/nx-lifecycle), and plans with the same [`lifecycle-planner`](https://www.npmjs.com/package/lifecycle-planner). For a worked example of the problem, see [WHY-NX-LIFECYCLE.md](https://github.com/JacobLey/leyman/blob/main/apps/nx-lifecycle/WHY-NX-LIFECYCLE.md). Guides and the full reference are on the [docs site](https://jacobley.github.io/leyman/packages/turbo-lifecycle/).

## Contents

- [Install](#install)
- [Getting started](#getting-started)
- [Configuration](#configuration)
  - [stages](#stages)
  - [bindings](#bindings)
- [What it writes](#what-it-writes)
  - [Package turbo.json files](#package-turbojson-files)
- [Caching](#caching)
- [CLI](#cli)
  - [explain](#explain)
- [Errors](#errors)
- [Compared to alternatives](#compared-to-alternatives)
- [Also See](#also-see)

## Install

```sh
npm i -D turbo-lifecycle
```

Install it in the workspace root, next to `turbo`. `turbo` is a peer dependency, `^2.7.5` (the first release that accepts a task `description`, which marks the generated tasks). Requires Node.js 24 or later.

## Getting started

1. Write `lifecycle.json` in the workspace root, next to `turbo.json`:

   ```json
   {
       "$schema": "./node_modules/turbo-lifecycle/out/schema.json",
       "stages": {
           "check": { "hooks": ["lint"] },
           "build": { "dependsOn": ["^build"], "hooks": ["pre", "run"] },
           "test": { "dependsOn": ["build"], "hooks": ["run"] },
           "verify": { "dependsOn": ["check", "test"] }
       },
       "bindings": {
           "lint": "check:lint",
           "codegen": "build:pre",
           "compile": "build:run",
           "unit": "test:run"
       }
   }
   ```

2. Bind the scripts your packages already have. Each key of `bindings` is a task name, the name of a `package.json` script as Turborepo runs it. A task keeps its definition in `turbo.json` (`outputs`, `inputs`...), and only its `dependsOn` is rewritten. A bound task without one gets an entry.

   Every stage and hook becomes a task, so a script can't have the name of a stage. With a `test` stage, rename a `test` script to something like `unit` and bind that.

3. Run it:

   ```sh
   npx turbo-lifecycle --write
   ```

   `turbo run verify` now runs every stage in order.

4. Add the check to CI, which fails if `turbo.json` is out of date with `lifecycle.json`:

   ```sh
   npx turbo-lifecycle
   ```

   Without `--write` nothing is written, wherever it runs.

5. Commit `lifecycle.json` and the updated `turbo.json`. Run `turbo-lifecycle --write` again whenever you change `lifecycle.json`.

## Configuration

`lifecycle.json` has `stages` and `bindings`, both required. Its JSON schema ships as `out/schema.json`.

### `stages`

Each key is a stage name. Stage and hook names can't contain `#` or `^`, which Turborepo reads as a package (`pkg#task`) or a dependency (`^task`).

| Field       | Type       | Description                                                                                                                                                                                                                                                                                                              |
| ----------- | ---------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `hooks`     | `string[]` | The steps of the stage, in order. Each becomes a `stage:hook` task. Without hooks, tasks are bound to the stage itself.                                                                                                                                                                                                  |
| `dependsOn` | `string[]` | What the stage runs after, in Turborepo's own format: `build` (the package's own stage), `^build` (the stage of each package it depends on), `web#build` (one package) or `//#build` (the root). It can name a stage or any other task, but not another stage's hooks (`^build:pre` is rejected, so depend on `^build`). |

Each stage generates a chain of tasks. For `build` with hooks `pre` and `run`:

```
build:_ → build:pre → build:run → build
```

`build:_` is the stage's anchor, the task that starts it, and carries the stage's `dependsOn`. Each hook waits for the one before it and for the tasks bound to it, and a bound task waits for the hook before its own. Other stages and your own tasks should depend on `build`, the stage's entry point, rather than on its hooks.

### `bindings`

Task names mapped to the hook they run in (`build:run`), or to a stage without hooks (`verify`). A stage with hooks only takes bindings to its hooks. Bind the plain task name, without `#` or `^`: a root `pkg#task` entry gets the hook of `task`. Several tasks can share a hook, and they run in parallel. A task that isn't a script of any package is a warning, since Turborepo runs nothing for it and it is usually a typo.

## What it writes

For each stage and hook, a task with no script, whose `description` marks it as generated:

```jsonc
// turbo.json, for the example above
{
    "tasks": {
        "codegen": { "outputs": ["src/generated/**"], "dependsOn": ["build:_"] },
        "compile": { "outputs": ["dist/**"], "dependsOn": ["build:pre"] },
        // ...
        "build:_": {
            "description": "turbo-lifecycle: anchor of stage build",
            "dependsOn": ["^build"]
        },
        "build:pre": {
            "description": "turbo-lifecycle: hook pre of stage build",
            "dependsOn": ["build:_", "codegen"]
        },
        "build:run": {
            "description": "turbo-lifecycle: hook run of stage build",
            "dependsOn": ["build:pre", "compile"]
        },
        "build": {
            "description": "turbo-lifecycle: stage build",
            "dependsOn": ["build:run"]
        }
    }
}
```

- Generated tasks are updated where they are, and added at the end of `tasks` otherwise. Don't edit them, since the next run replaces them. A task with the marker and any field but `description` and `dependsOn` is an error, since turbo-lifecycle would replace or remove a task of yours: give your own tasks another description.
- A task with the marker that `lifecycle.json` no longer generates, such as the hook of a renamed stage, is removed, along with the dependencies turbo-lifecycle wrote on it.
- Every other task keeps its definition. A bound task gets the hook before its own in its `dependsOn`, in place of the one it had for an earlier binding. A task that isn't bound is left as it was.
- An entry of yours on an anchor or hook, or on a stage that is gone, is an error: depend on the stage instead (`build` rather than `build:run`).
- A root `pkg#task` entry replaces the whole `task` definition for that package, so a bound one gets the hook too.
- A comment next to an entry that changes may move or go: removing a stale task can take the comment above it, and appending to a `dependsOn` list moves a comment after its last entry to after the new one. Comments elsewhere stay, and the file stays valid.
- Your own `dependsOn` entries are kept, in order, before the hook. To make a bound task also wait for something else, add it to the task's `dependsOn`.

The output depends only on `turbo.json` and `lifecycle.json`, so running it twice changes nothing. The files are formatted with the workspace's Biome or Prettier, if it has one, using the config found from the workspace root and its ignore settings (see [`format-file`](https://www.npmjs.com/package/format-file)). A file the formatter rejects, such as one with trailing commas that Turborepo accepts but Biome doesn't, is an error.

### Package turbo.json files

turbo-lifecycle finds the packages with `turbo ls`, using the workspace's own `turbo`, and reads each one's `turbo.json` (or `turbo.jsonc`).

A `dependsOn` in a package `turbo.json` replaces the root's list, so the package's task would lose its hook. turbo-lifecycle rewrites it like the root's, and adds the hook before its own to a bound task. A list that starts from the root's with `"$TURBO_EXTENDS$"` already has the hook, so it gets none.

```json
// packages/web/turbo.json, with "unit": "test:run"
{
    "extends": ["//"],
    "tasks": {
        "unit": { "dependsOn": ["^compile", "test:_"] }
    }
}
```

A package can't define a stage or hook task, since it would replace the generated one.

## Caching

Turborepo includes the hash of every task a task depends on in its own hash, so a task's place in the order is also part of its cache key. A task that runs after `build` misses the cache whenever anything in `build` changes, whatever its own `inputs` say. (Nx keeps ordering and hashing apart.)

That matters for cheap checks with narrow `inputs`, such as a lint that only reads its config and `src/`. Bound to a hook after `build`, it reruns on every source edit anywhere upstream. Put such checks in a stage that runs early and depends on nothing (the `check` stage above), and have a final stage (`verify`) depend on both.

## CLI

```sh
npx turbo-lifecycle [--config-file lifecycle.json] [--cwd .] [--write] [--dry-run]
```

| Flag              | Type      | Default                                 | Description                                                                                                                                          |
| ----------------- | --------- | --------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------- |
| `--config-file`   | `string`  | `lifecycle.json`                        | Config file with `stages` and `bindings`, relative to `--cwd`.                                                                                       |
| `--cwd`           | `string`  | `.`                                     | The workspace root, where `turbo.json` is. A package directory is an error.                                                                          |
| `--write`         | `boolean` | `false`                                 | Write the files. Without it, nothing is written, and the command fails listing the files that are out of date.                                       |
| `--check`, `--ci` | `boolean` | `true`, unless `--write` or `--dry-run` | Write nothing, and fail listing the files that are out of date. `--no-check` and `--no-ci` are the same as `--write`. Fails together with `--write`. |
| `--dry-run`       | `boolean` | `false`                                 | Print which files would change, without writing them or failing, unless `--check` is given.                                                          |

For one command, such as an npm script, that writes on your machine and checks in CI, add `--write` only when `CI` is empty, which a POSIX shell can do:

```sh
turbo-lifecycle $(test -n "$CI" || echo --write)
```

It prints each file it updates. Every file is read and checked before any is written, and if writing or formatting one fails, every file written is restored, so an error leaves the workspace as it was.

### `explain`

Prints what runs, in which order, for the stages of a package: each stage after the stages it depends on, its hooks, and the bound tasks the package runs in each. A `^` dependency lists the upstream packages it runs, and `also after` lists a bound task's other dependencies (`task` in the same package, `pkg#task` in another).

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

It reports what Turborepo will run, because it reads Turborepo's own dry run of the stages (`turbo run <stages> --filter=<package> --dry=json`), after every package `turbo.json` is merged. A bound task the package has no script for runs nothing, so it is left out, and a hook with no task left says `(nothing bound)`. The stages and bindings come from `--config-file` (default `lifecycle.json`), and `--cwd` is the workspace root, as for the main command. `turbo.json` must be up to date with `lifecycle.json`, or it fails as the check does, since Turborepo runs what the files say.

## Errors

turbo-lifecycle exits with code 1 and a message naming the file and what to change when:

- `lifecycle.json` is missing or invalid, or its stages and bindings can't work together (a binding to a hook that doesn't exist, a hook listed twice, a stage that depends on another stage's hook...);
- a stage, hook or binding has `#` or `^` in its name;
- a task in the root `turbo.json` has the name of a stage or hook (`build`, `web#build:pre`), or a package `turbo.json` defines one;
- a task of yours has a `description` starting with `turbo-lifecycle:`, the marker of generated tasks;
- a stage depends on a task that turbo-lifecycle generated before but no longer does;
- a task of yours depends on an anchor or hook, or on a stage that is no longer configured;
- `--cwd` doesn't exist, or isn't the workspace root: its `turbo.json` has `extends`, so it is a package's;
- there is no `turbo.json`, or both `turbo.json` and `turbo.jsonc`, in a directory, or one can't be read (a directory, or no permission);
- `turbo` isn't installed in the workspace root, or `turbo ls` fails or prints output turbo-lifecycle doesn't recognize;
- the formatter fails on a file it wrote, which prints the formatter's own message;
- without `--write`, or for `explain`, the files are out of date with `lifecycle.json`. The message ends with how to update them;
- for `explain`, the package or stage doesn't exist.

## Compared to alternatives

The alternative is writing every `dependsOn` by hand. In an Nx workspace, use [`nx-lifecycle`](https://www.npmjs.com/package/nx-lifecycle), which infers the same stages without writing files.

## Also See

- [`nx-lifecycle`](https://www.npmjs.com/package/nx-lifecycle): the same stages, hooks and bindings for Nx.
- [`lifecycle-planner`](https://www.npmjs.com/package/lifecycle-planner): the planner both are built on.
