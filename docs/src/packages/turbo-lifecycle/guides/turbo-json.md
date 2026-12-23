---
description: Which tasks turbo-lifecycle writes into turbo.json, how it rewrites the dependsOn of your tasks and package overrides, and how it removes stale tasks.
---

# How turbo.json is written

turbo-lifecycle edits the root `turbo.json` (or `turbo.jsonc`) and the `turbo.json` of each package. It edits one key at a time, so comments and the layout of everything it doesn't change stay as they were. A comment next to an entry that changes may move or go: removing a stale task can take the comment above it, appending to a `dependsOn` list moves a comment after its last entry to after the new one, and a `dependsOn` list that loses an entry is rewritten whole, dropping any comments inside it. The file stays valid either way. It then formats the files it changed with the workspace's Biome or Prettier, if there is one, using the config found from the workspace root. If the formatter fails on a file (Biome rejects trailing commas, which Turborepo accepts), every file is restored and the error prints the formatter's message. The output depends only on the files and `lifecycle.json`, so a second run changes nothing.

## Generated tasks

Each stage generates a chain of tasks with no script. For `build` with hooks `pre` and `run`:

```
build:_ → build:pre → build:run → build
```

| Task        | `dependsOn`                                        |
| ----------- | -------------------------------------------------- |
| `build:_`   | The stage's `dependsOn` (`^build`).                |
| `build:pre` | `build:_`, then every task bound to `build:pre`.   |
| `build:run` | `build:pre`, then every task bound to `build:run`. |
| `build`     | `build:run`.                                       |

A stage without hooks is `build:_ → build`, and its tasks are bound to `build` itself.

Each generated task has a `description` starting with `turbo-lifecycle:`, such as `"turbo-lifecycle: hook run of stage build"`. Turborepo rejects unknown keys in `turbo.json`, so the marker goes in `description`, a field for documentation that doesn't change how the task runs. Generated tasks are updated where they are, and added at the end of `tasks` when new. The next run replaces any edit to their `description` or `dependsOn`. A task with the marker and any other field, such as `outputs`, is an error rather than a generated task, since replacing or removing it would lose that field: give a task of your own a description that doesn't start with `turbo-lifecycle:`.

Turborepo runs a task with no script by running what it depends on, so `turbo run build` runs the whole chain in every package, and skips bound tasks a package has no script for.

## Your tasks

Every other root task keeps its definition, and only its `dependsOn` changes:

- A bound task gets the hook before its own, after your own entries. `compile`, bound to `build:run`, depends on `build:pre`. It replaces the one from an earlier binding.
- A bound task with no entry in `turbo.json` gets one, `{ "dependsOn": [<the hook before its own>] }`.
- A task without `dependsOn` that isn't bound stays without one.

An entry of yours on an anchor or hook (`build:_`, `build:pre`) is an error, in the root and in packages. Only the lifecycle depends on those, so depend on the stage instead (`build`).

A root `pkg#task` entry replaces the whole `task` definition for that package, so a bound one gets the hook too:

```json
{
    "tasks": {
        "compile": { "outputs": ["dist/**"], "dependsOn": ["build:pre"] },
        "web#compile": { "outputs": [".next/**"], "dependsOn": ["//#setup", "build:pre"] }
    }
}
```

Your own tasks may depend on stages, such as `build` or `^test`.

## Package turbo.json files

turbo-lifecycle lists the packages with `turbo ls`, from the workspace's own `turbo`, and reads each package's `turbo.json` or `turbo.jsonc`.

A `dependsOn` set in a package replaces the root's, so without the hook, the package's bound task would run before its stage starts. turbo-lifecycle rewrites the list as it does the root's:

```json
// packages/web/turbo.json, with "unit": "test:run"
{
    "extends": ["//"],
    "tasks": {
        "unit": { "dependsOn": ["^compile", "test:_"] }
    }
}
```

A list that starts with `"$TURBO_EXTENDS$"` adds to the root's list, which already has the hook, so it gets none. turbo-lifecycle doesn't add `$TURBO_EXTENDS$` to other lists. It would bring back the root's other dependencies, which the package replaced.

A package can't define a stage or hook task, because it would replace the generated one. turbo-lifecycle fails, naming the file.

## Stale tasks

A task with the marker that `lifecycle.json` no longer generates is stale, such as the hooks of a renamed stage. turbo-lifecycle removes it, and the dependencies it wrote on it. A stage or a task of yours that depends on a stale task is an error, since it would then wait for nothing. After renaming a stage, correct those entries.

## Removing turbo-lifecycle

The generated tasks are ordinary Turborepo tasks. Remove the package and `lifecycle.json`, and `turbo.json` works as it is, to be edited by hand from then on.
