---
description: Install turbo-lifecycle, declare stages and bindings, write turbo.json and check it in CI.
---

# Getting started

## Install

Install turbo-lifecycle in the workspace root, next to `turbo`:

::: code-group

```sh [npm]
npm i -D turbo-lifecycle
```

```sh [pnpm]
pnpm add -D turbo-lifecycle
```

```sh [yarn]
yarn add -D turbo-lifecycle
```

:::

::: tip
turbo-lifecycle requires Node.js 24 or later, and `turbo` 2.7.5 or later, the first release that accepts the `description` it marks generated tasks with.
:::

## Write lifecycle.json

Put `lifecycle.json` in the workspace root, next to `turbo.json`:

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

- `stages` declares the workflow. `build` waits for the `build` of each package the package depends on (`^build`), then runs its hooks in order. `test` waits for the package's own `build`, and `verify` for both `check` and `test`.
- `bindings` puts tasks into hooks: `codegen` runs in `build:pre`, `compile` in `build:run`.

## Bind your scripts

A bound task is a `package.json` script, as Turborepo runs it. Keep its definition in `turbo.json` (`outputs`, `inputs`, `env`...): turbo-lifecycle only rewrites its `dependsOn`, and adds an entry for a bound task that has none.

```jsonc
// turbo.json
{
    "tasks": {
        // Generated clients, which the compiler reads
        "codegen": { "outputs": ["src/generated/**"] },
        "compile": { "outputs": ["dist/**"] },
        "lint": {},
        "unit": {}
    }
}
```

Each stage and hook becomes a task in `turbo.json`, which would take the place of a script with the same name, so turbo-lifecycle rejects that name for your own tasks. With a `test` stage, rename the `test` script (to `unit` here) and bind that.

## Write turbo.json

```sh
npx turbo-lifecycle
```

It prints each file it updates. `turbo.json` now has a task for each stage and hook, and the bound tasks depend on the hook before their own:

```jsonc
{
    "tasks": {
        "codegen": { "outputs": ["src/generated/**"], "dependsOn": ["build:_"] },
        "compile": { "outputs": ["dist/**"], "dependsOn": ["build:pre"] },
        // ...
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

Run a stage like any other task:

```sh
npx turbo run verify
```

To see what that runs in one package, and in which order, explain it (`web` here is the name of one of your packages):

```sh
npx turbo-lifecycle explain web
```

It prints each stage with its hooks and the tasks `web` runs in them, read from Turborepo's own dry run. See [`explain`](/packages/turbo-lifecycle/reference/cli#explain).

## Check it in CI

Commit `lifecycle.json` and `turbo.json`. In CI, run the check, which writes nothing and fails listing the files that are out of date:

```sh
npx turbo-lifecycle --check
```

Under CI it checks by default, so a plain `npx turbo-lifecycle` does the same there.

## Add a step

To format the generated clients before compiling, add a hook and bind the task to it:

```json
{
    "stages": {
        "build": { "dependsOn": ["^build"], "hooks": ["pre", "format", "run"] }
    },
    "bindings": {
        "format-generated": "build:format"
    }
}
```

Run `npx turbo-lifecycle` again. `format-generated` runs after `codegen`, and `compile` now depends on `build:format` instead of `build:pre`, so it runs after `format-generated`.

## Next steps

- [How turbo.json is written](/packages/turbo-lifecycle/guides/turbo-json): generated tasks, package overrides and stale tasks.
- [Caching](/packages/turbo-lifecycle/guides/caching): why cheap checks belong in an early stage.
- [Configuration](/packages/turbo-lifecycle/reference/configuration) and [CLI](/packages/turbo-lifecycle/reference/cli) reference.
