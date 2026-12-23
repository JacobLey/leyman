---
description: Every option of the nx-lifecycle plugin and executor.
---

# Configuration

The plugin and executor take the same `stages` and `bindings`. The plugin's options are typed as `LifecyclePluginOptions`, exported from `nx-lifecycle/plugin`:

```ts
import type { LifecyclePluginOptions } from 'nx-lifecycle/plugin';

export const options = {
    stages: {
        build: { hooks: ['pre', 'run', 'post'], dependsOn: ['^build'] },
        test: { hooks: ['run', 'report'], dependsOn: ['build'] },
    },
    bindings: {
        tsc: 'build:run',
        mocha: 'test:run',
    },
} satisfies LifecyclePluginOptions;
```

A JSON Schema for the executor's config file is published at `nx-lifecycle/out/schema.json`, for editor completion with `"$schema"`.

## `stages`

Required. Stages by name.

| Field       | Type          | Default | Description                                                                                                                                                                               |
| ----------- | ------------- | ------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `hooks`     | `string[]`    | `[]`    | Steps inside the stage, in order. Each becomes a `stage:hook` target, like `build:run`, so hooks are unique, non-empty and not `_`. Without hooks, targets are bound to the stage itself. |
| `dependsOn` | `dependsOn[]` | `[]`    | What the stage runs after, in Nx's [`dependsOn`](https://nx.dev/reference/project-configuration#dependson) format. Can't name another stage's anchor or hooks.                            |

See [Stages and hooks](/packages/nx-lifecycle/guides/stages-and-hooks) for the targets each stage generates.

## `bindings`

Required. Maps target names to the hook they run in, as `stage:hook`, or `stage` for a stage without hooks.

```json
{
    "bindings": {
        "tsc": "build:run",
        "gradle": "build:run",
        "eslint": "lint"
    }
}
```

A binding applies to every project whose `project.json` declares the target, e.g. `"tsc": {}`. Its implementation can come from `targetDefaults`. Any number of targets can be bound to the same hook.

## `allowUnusedBindings`

`boolean`, `false` by default.

A binding whose target no project has fails, since it is usually a typo that would leave the target out of its stage. Set this to `true` when the bindings cover targets that projects add later, such as a generator's full set.

## `check`

Executor only. `boolean`, `true` by default, or `false` with `dryRun`.

Writes nothing, and fails if `nx.json` or any `project.json` is out of date. Only `false` (`--no-check` on the command line) writes them.

## `unsafeCheckInCi`

Executor only. `boolean`, `false` by default.

Checks in CI, as [ci-info](https://www.npmjs.com/package/ci-info) detects it, and writes anywhere else, so what the target does depends on where it runs. Fails together with `check`. See [Check in CI](/packages/nx-lifecycle/guides/executor#check-in-ci).

## `dryRun`

Executor only. `boolean`, `false` by default.

Lists the files that would be written, but writes nothing. Only fails on them when `check` is `true`.

## Executor options

| Option                                                      | Type      | Default                                              | Description                                                                                           |
| ----------------------------------------------------------- | --------- | ---------------------------------------------------- | ----------------------------------------------------------------------------------------------------- |
| `configFile`                                                | `string`  | `lifecycle.json`                                     | Config file with `stages` and `bindings`, resolved from `cwd`. Used when they aren't passed directly. |
| `cwd`                                                       | `string`  | the current directory (the workspace root, under Nx) | Directory `configFile` is resolved from.                                                              |
| `stages`, `bindings`                                        |           |                                                      | Passed directly, instead of `configFile`.                                                             |
| `check`, `unsafeCheckInCi`, `dryRun`, `allowUnusedBindings` | `boolean` |                                                      | As above. Can also be set in the config file, where the options win over them.                        |
