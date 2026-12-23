---
description: Every field of turbo-lifecycle's lifecycle.json.
---

# Configuration

turbo-lifecycle reads `lifecycle.json` from the workspace root, or the file `--config-file` names. It is plain JSON, with `stages` and `bindings`, both required, and an optional `$schema`. Any other key is an error.

The JSON Schema ships in the package as `out/schema.json`, for editor completion:

```json
{
    "$schema": "./node_modules/turbo-lifecycle/out/schema.json"
}
```

## `stages`

Required. Stages by name.

| Field       | Type       | Default | Description                                                                                                                                                                       |
| ----------- | ---------- | ------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `hooks`     | `string[]` | `[]`    | Steps of the stage, in order. Each becomes a `stage:hook` task, like `build:run`, so hooks are unique, non-empty and not `_`. Without hooks, tasks are bound to the stage itself. |
| `dependsOn` | `string[]` | `[]`    | What the stage runs after, in Turborepo's format: `task`, `^task`, `pkg#task` or `//#task`. Can name a stage or any other task, but not another stage's anchor or hooks.          |

Stage and hook names can't contain `#` or `^`, which Turborepo reads as a package (`pkg#task`) or as the packages a package depends on (`^task`). A stage named like another stage's hook task is an error (a stage `build:run` beside `build`'s hook `run`), as is a stage that depends on another stage's hook. The error suggests depending on the stage instead, with the same prefix: `^build` for `^build:pre`.

A stage with any other field is an error, so a misspelled `dependsOn` can't go unnoticed.

See [How turbo.json is written](/packages/turbo-lifecycle/guides/turbo-json) for the tasks each stage generates.

## `bindings`

Required. Maps task names to the hook they run in, as `stage:hook`, or `stage` for a stage without hooks.

```json
{
    "bindings": {
        "codegen": "build:pre",
        "compile": "build:run",
        "unit": "test:run"
    }
}
```

A binding is an error when it names a hook that doesn't exist, an anchor (`build:_`), or a stage that has hooks, or when the bound task is itself a stage or hook. A bound task is a plain task name, without `#` or `^`: to bind a root `pkg#task` entry, bind `task`, and the entry gets the hook too. Several tasks can share a hook, and run in parallel.

A bound task that isn't a script of any package is a warning, since Turborepo runs nothing for it and it is usually a typo.
