<div style="text-align:center">

# nx-lifecycle

[Nx](https://nx.dev/) plugin that derives every `dependsOn` from declared lifecycle stages (build, test, …) and the targets bound to them.

[![npm package](https://badge.fury.io/js/nx-lifecycle.svg)](https://www.npmjs.com/package/nx-lifecycle)
[![License](https://img.shields.io/npm/l/nx-lifecycle.svg)](https://github.com/JacobLey/leyman/blob/main/apps/nx-lifecycle/LICENSE)

</div>

Nx targets each do one task, such as codegen, type checking, linting, running tests or enforcing coverage. Some depend on each other, and others can run in parallel. Nx orders them with each target's [`dependsOn`](https://nx.dev/reference/project-configuration#dependson), but writing those by hand means every target has to know about the others, including those of its dependencies. Adding a step in the middle (a post-build step after `tsc`, say) means updating every target that depended on the step before it, in every project that has it.

`nx-lifecycle` is an Nx plugin that splits this into two parts. You declare the high-level stages once, like a `build` stage with hooks `pre`, `run` and `post`, and a `test` stage that runs after `build`. Then you bind your actual targets to those hooks (`tsc` to `build:run`, `mocha` to `test:run`), and the plugin works out every `dependsOn`. Running `nx run <project>:build` then runs whatever building means for that project, in the right order.

Adding a step (codegen, lint, a post-build step) is one new binding, and every target after it is rewired in every project. Each project only gets the bound targets it declares, so TypeScript, Go and Java projects can all share the same `build` and `test` stages.

The plugin infers these targets when Nx builds the project graph, so there is nothing to commit. If a project's own `dependsOn` breaks the wiring, it fails and tells you the entry to add. If you would rather have the wiring in your files, an executor writes it out instead.

Guides and the full reference are on the [docs site](https://jacobley.github.io/leyman/packages/nx-lifecycle/). For a worked example of the problem and how the stages solve it, see [WHY-NX-LIFECYCLE.md](https://github.com/JacobLey/leyman/blob/main/apps/nx-lifecycle/WHY-NX-LIFECYCLE.md).

## Contents

- [Install](#install)
- [Plugin](#plugin)
  - [Overriding inferred targets](#overriding-inferred-targets)
  - [Limitations](#limitations)
  - [Migrating from the executor](#migrating-from-the-executor)
- [Executor](#executor)
- [Configuration](#configuration)
  - [stages](#stages)
  - [bindings](#bindings)
  - [allowUnusedBindings](#allowunusedbindings)
  - [check](#check)
  - [unsafeCheckInCi](#unsafecheckinci)
  - [dryRun](#dryrun)
- [CLI](#cli)
  - [explain](#explain)
  - [Errors](#errors)
- [Upgrading to 2.0](#upgrading-to-20)
- [Compared to alternatives](#compared-to-alternatives)

## Install

```sh
npm i -D nx-lifecycle nx @nx/devkit
```

`nx-lifecycle` wires targets in one of two ways:

- The [plugin](#plugin) (recommended) infers the lifecycle targets whenever Nx builds the project graph. Nothing is written to files.
- The [executor](#executor) writes the lifecycle targets into `nx.json` and every `project.json`, to be committed. CI checks they are up to date.

Both take the same [stages](#stages) and [bindings](#bindings). Requires Node.js 24 or later, and Nx 22, 23 or 24. `nx` and `@nx/devkit` are peer dependencies, so `nx-lifecycle` runs with the Nx of your workspace. Keep the two at the same version, as Nx asks of all its packages.

The package ships a skill for coding agents, `skills/nx-lifecycle/SKILL.md`, which explains how the workspace orders its targets and how to add one without breaking the wiring. pnpm (12.11 or later) links it into your agent's skills once you approve it, with `pnpm approve` or `nx-lifecycle: { skills: true }` under `permissions` in `pnpm-workspace.yaml`.

## Plugin

Add the plugin to `nx.json`, with stages and bindings as its options. Install `nx-lifecycle` in the workspace root `package.json`, where Nx resolves plugins.

```json
// nx.json
{
    "plugins": [
        {
            "plugin": "nx-lifecycle/plugin",
            "options": {
                "stages": {
                    "build": {
                        "hooks": ["pre", "run", "post"],
                        "dependsOn": ["^build"]
                    },
                    "test": {
                        "hooks": ["run", "report"],
                        "dependsOn": ["build"]
                    }
                },
                "bindings": {
                    "tsc": "build:run",
                    "mocha": "test:run"
                }
            }
        }
    ]
}
```

The options type is `LifecyclePluginOptions`, exported from `nx-lifecycle/plugin` (`import type { LifecyclePluginOptions } from 'nx-lifecycle/plugin'`), so options written in TypeScript can be checked with `const options = { stages, bindings } satisfies LifecyclePluginOptions;`.

Every project with a `project.json` gets the [stage targets](#generated-targets), even if it declares nothing bound to them. A bound target is wired in a project when its `project.json` declares it (`"tsc": {}`), even if the implementation comes from `targetDefaults`. `nx show project <name>` lists the inferred targets.

### Overriding inferred targets

Nx applies `nx.json` `targetDefaults` and `project.json` on top of inferred targets. A `dependsOn` there replaces the inferred one rather than merging with it. So:

- Don't define the stage targets (`build`, `build:_`, `build:run`…) yourself.
- If a bound target sets its own `dependsOn`, include its lifecycle dependency, which is the hook before its own (or `<stage>:_` for the first hook).

```json
// project.json, with "e2e-test": "test:run"
{
    "targets": {
        "e2e-test": {
            "dependsOn": [{ "target": "build", "projects": ["my-server"] }, "test:_"]
        }
    }
}
```

Every time Nx builds the project graph, the plugin checks the merged configuration, and fails with the entry to add if a bound target lost its lifecycle dependency.

### Limitations

- Only projects with a `project.json` get lifecycle targets. A bound target in any other project fails, rather than run outside of its stage.
- A target created by another Nx plugin is only wired if it is also declared in `project.json`.
- Nx must load the plugin before it can build anything, so a workspace can't use the plugin from its own unbuilt source. Depend on a published version.

### Migrating from the executor

1. Add the plugin to `nx.json`, with the options of the executor.
2. Remove the `lifecycle` target that runs the executor.
3. In `nx.json` `targetDefaults`, delete every target with a `__lifecycle` configuration, and remove lifecycle targets from the `dependsOn` of bound targets. Delete `dependsOn` if nothing else is left in it, as an empty list replaces the inferred one.
4. Optionally delete the lifecycle targets (`"build:_": {}`…) from each `project.json`. They are empty, so they don't override anything.
5. Run `nx show projects`. The plugin reports any target that still overrides its wiring.

## Executor

Use the [plugin](#plugin) unless the workspace develops `nx-lifecycle` itself, or you want every `dependsOn` visible in the files.

Register it as a target in a `project.json`. Because `lifecycle` manages dependencies for the rest of your targets, it should live in a project outside your normal build and test graph, such as a root-level management package. See [Nx-lifecycle's own monorepo config](https://github.com/JacobLey/leyman/blob/main/leyman/main/lifecycle.json) for a real example.

```json
{
    "targets": {
        "lifecycle": {
            "executor": "nx-lifecycle:lifecycle",
            "options": {
                "cwd": "{projectRoot}",
                "configFile": "lifecycle.json"
            }
        }
    }
}
```

`nx-lifecycle` reads your stage and binding configuration, and works out the `dependsOn` entries of `nx.json` and all relevant `project.json` files. By default it writes nothing, and fails if any of them is out of date. `--no-check` writes them:

```sh
nx run workspace:lifecycle --no-check   # write the files
nx run workspace:lifecycle              # fail if any is out of date, e.g. in CI
```

For a target that writes on your machine and checks in CI, see [`check`](#check).

The generated targets use the [noop](https://nx.dev/nx-api/nx/executors/noop) executor and should never be invoked directly or have their configuration edited by hand. Commit the generated output to version control, and rerun the executor with `--no-check` whenever you add, remove, or rename targets.

A target of your own with the name of a stage or hook fails the run, rather than being replaced: rename it, and bind it to a hook. So does a `package.json` script with that name, since Nx would run the script instead of the stage. To keep the script's name, list only the others in `nx.includedScripts` of that `package.json`, and Nx doesn't make it a target.

Your own targets can depend on lifecycle-managed targets, and that is how it is meant to be used. Your targets depend on the abstract stages, and `nx-lifecycle` wires each stage to the concrete targets bound to it.

You can pass `stages` and `bindings` inline in the executor's `options` in `project.json`, or point the executor at a separate JSON file. `configFile` (default `lifecycle.json`) is resolved from `cwd`, which defaults to the workspace root, so set `cwd` to `{projectRoot}` for a file beside `project.json`. The file can also set `check`, `unsafeCheckInCi`, `dryRun` and `allowUnusedBindings`, and its JSON Schema ships as `out/schema.json` (`"$schema": "./node_modules/nx-lifecycle/out/schema.json"`).

```json
// project.json — inline config
{
    "targets": {
        "lifecycle": {
            "executor": "nx-lifecycle:lifecycle",
            "options": {
                "stages": {
                    "build": {
                        "hooks": ["pre", "run", "post"],
                        "dependsOn": ["^build"]
                    },
                    "test": {
                        "hooks": ["run", "report"],
                        "dependsOn": ["build"]
                    }
                },
                "bindings": {
                    "tsc": "build:run",
                    "mocha": "test:run"
                }
            }
        }
    }
}
```

```json
// project.json — file-based config
{
    "targets": {
        "lifecycle": {
            "executor": "nx-lifecycle:lifecycle",
            "options": {
                "cwd": "{projectRoot}",
                "configFile": "my-lifecycle-config.json"
            }
        }
    }
}
```

```json
// lifecycle.json — the config file
{
    "stages": {
        "build": {
            "hooks": ["pre", "run", "post"],
            "dependsOn": ["^build"]
        },
        "test": {
            "hooks": ["run", "report"],
            "dependsOn": ["build"]
        }
    },
    "bindings": {
        "tsc": "build:run",
        "mocha": "test:run"
    }
}
```

## Configuration

### `stages`

Required. No default.

Declares the abstract workflow stages that `nx-lifecycle` will own. Each key is a stage name, and its value configures the stage's hooks and upstream dependencies.

| Field       | Type          | Default | Description                                                                                                                                                                                                                                                                                                                                                                                                                           |
| ----------- | ------------- | ------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `hooks`     | `string[]`    | —       | Ordered list of sub-steps within the stage. The resulting target names are `stage:hook` (e.g. `build:run`). If omitted, the stage has no sub-steps and is referenced directly by name.                                                                                                                                                                                                                                                |
| `dependsOn` | `dependsOn[]` | —       | Upstream dependencies for this stage, using the same format as Nx's native [`dependsOn`](https://nx.dev/reference/project-configuration#dependson): `"build"` (this project's stage), `"^build"` (the stage of every dependency project), `{ "target": "build", "projects": ["my-server"] }`. Can name a stage or any other target, but not another stage's anchor or hook (`^build:post` is rejected, so depend on `build` instead). |

**Note:** If a stage declares `hooks`, bindings must reference a specific hook (`build:run`), not the stage name alone (`build`). A stage without hooks still generates an anchor: `lint:_ → eslint → lint`.

The config is checked whenever Nx builds the project graph, and fails for a binding that names a hook that doesn't exist, a stage that has hooks, an anchor (`build:_`) or a lifecycle target, for a stage `dependsOn` on another stage's anchor or hook, or on a name that is neither a stage nor a target of any project (for which Nx would run nothing), for a field of a stage other than `hooks` and `dependsOn`, and for hook and stage names that don't form distinct targets: an empty hook, a hook listed twice, a hook named `_` (the anchor), or a stage whose name another stage's target already has (stage `build:run` beside `build`'s hook `run`).

```json
{
    "stages": {
        "build": {
            "hooks": ["pre", "run", "post"],
            "dependsOn": ["^build"]
        },
        "test": {
            "hooks": ["run", "report"],
            "dependsOn": ["build"]
        }
    }
}
```

A stage without hooks (referenced directly by name):

```json
{
    "stages": {
        "build": {
            "dependsOn": ["^build"]
        }
    },
    "bindings": {
        "tsc": "build"
    }
}
```

#### Generated targets

Each stage generates a chain of `noop` targets. For `build` with hooks `pre`, `run`, `post`:

```
build:_ → build:pre → build:run → build:post → build
```

- `build:_` is the stage's **anchor**. It carries the stage's `dependsOn`, so every hook waits for it. Nothing can be bound to it.
- Each hook depends on the previous one, and a bound target depends on the hook before its own. Targets bound to the same hook run in parallel.
- `build` is the stage's public entry point. Other stages and your own targets should depend on it, not on its hooks.
- The targets declare no `outputs`. Nx would otherwise give a target named `build` or `prepare` the outputs `{projectRoot}/dist` and similar, so a bound target hashing its dependencies' outputs (`dependentTasksOutputFiles`) would hash its own project's last build.

### `bindings`

Required. No default.

Maps your project's concrete target names to lifecycle stage hooks. Each key is the name of an existing Nx target (like `tsc` or `mocha`), and its value is the stage or hook it runs in.

```json
{
    "bindings": {
        "tsc": "build:run",
        "mocha": "test:run"
    }
}
```

Multiple targets from different languages or toolchains can bind to the same hook:

```json
{
    "bindings": {
        "tsc": "build:run",
        "gradle": "build:run"
    }
}
```

A binding applies to every project that defines the target, through `targetDefaults` or its own `project.json`. A project opts in by defining it (e.g. `"tsc": {}`). A binding whose target no project has fails, in the plugin, the executor and the command, since it is usually a typo that would leave the target out of its stage. [`allowUnusedBindings`](#allowunusedbindings) accepts it.

#### Project-specific dependencies

With the plugin, see [Overriding inferred targets](#overriding-inferred-targets) instead. With the executor, a project can't change a stage's `dependsOn`, but it can add dependencies to its own bound targets. `nx-lifecycle` keeps the entries of its `dependsOn` and appends the hook dependency after them:

```json
// project.json
{
    "targets": {
        "e2e-test": {
            "dependsOn": [{ "target": "build", "projects": ["my-server"] }]
        }
    }
}
```

An entry on an anchor or hook, in any target, fails the run, unless `nx-lifecycle` wrote it. Depend on the stage instead (`build` rather than `build:run`).

Use this sparingly. If many projects need the same dependency, it belongs in the stage.

### `allowUnusedBindings`

| Type      | Default |
| --------- | ------- |
| `boolean` | `false` |

When `true`, a binding whose target no project has is fine, for bindings that cover targets projects add later, such as a generator's full set. It is an option of the plugin, the executor, the config file and the command (`--allow-unused-bindings`).

### `check`

Executor only.

| Type      | Default                          |
| --------- | -------------------------------- |
| `boolean` | `true`, or `false` with `dryRun` |

When `true`, the executor writes nothing and fails if `nx.json` or any `project.json` is out of sync with what `nx-lifecycle` would generate, so CI verifies that generated configs are committed and up to date. Only `false` (`--no-check` on the command line) writes files.

The default is the same everywhere. A target that writes on your machine and checks in CI can run the [command](#cli) instead, and add `--write` only when `CI` is empty, which a POSIX shell can do:

```json
{
    "targets": {
        "lifecycle": {
            "command": "nx-lifecycle --cwd {projectRoot} $(test -n \"$CI\" || echo --write)"
        }
    }
}
```

### `unsafeCheckInCi`

Executor only.

| Type      | Default |
| --------- | ------- |
| `boolean` | `false` |

When `true`, checks in CI, as [`ci-info`](https://www.npmjs.com/package/ci-info) detects it, and writes anywhere else. An executor's options can't depend on the environment, so this is how one target does both. It is `unsafe` because what the target does then depends on where it runs. It fails together with `check`. In the config file it is overridden by a `check` in the executor's options, and the other way around.

### `dryRun`

Executor only.

| Type      | Default |
| --------- | ------- |
| `boolean` | `false` |

When `true`, performs all computation but skips writing any files, and doesn't fail on files that are out of date. With `check: true` it still fails.

## CLI

`nx-lifecycle` installs an `nx-lifecycle` command (also available as `lifecycle`). It does what the executor does. The CLI has no inline options, so it reads its configuration from a config file.

```sh
npx nx-lifecycle --help
npx nx-lifecycle --config-file ./my-lifecycle.json --write   # write the files
npx nx-lifecycle --config-file ./my-lifecycle.json           # fail if any is out of date, e.g. in CI
```

| Flag                      | Type      | Default                                 | Description                                                                                                                            |
| ------------------------- | --------- | --------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------- |
| `--config-file`           | `string`  | `lifecycle.json`                        | Path to the lifecycle config file.                                                                                                     |
| `--write`                 | `boolean` | `false`                                 | Write the files. Without it, nothing is written, and the command fails if any file is out of sync.                                     |
| `--check`, `--ci`         | `boolean` | `true`, unless `--write` or `--dry-run` | Don't write, and fail if any file is out of sync. `--no-check` and `--no-ci` are the same as `--write`. Fails together with `--write`. |
| `--unsafe-check-in-ci`    | `boolean` | `false`                                 | Check in CI and write anywhere else, as [`unsafeCheckInCi`](#unsafecheckinci). Fails together with any of the flags above.             |
| `--dry-run`               | `boolean` | `false`                                 | Compute changes without writing files, and without failing on them unless `--check` is given.                                          |
| `--allow-unused-bindings` | `boolean` | `false`                                 | Accept a binding whose target no project has.                                                                                          |
| `--cwd`                   | `string`  | `.`                                     | Directory other paths are resolved from.                                                                                               |

`check`, `unsafeCheckInCi`, `dryRun` and `allowUnusedBindings` in the config file are the defaults of the flags, and the flags win (`--write` writes even if the file has `check: true`).

### `explain`

Prints what runs, in which order, for the stages of a project: each stage after the stages it depends on, its hooks, and the bound targets the project declares. A `^` dependency lists the upstream projects it runs.

```sh
npx nx-lifecycle explain my-lib       # every stage
npx nx-lifecycle explain my-lib test  # test, and the stages it runs after
```

```
my-lib

1. build
   after: ^build (my-utils)
   build:pre (nothing bound)
   build:run
     tsc

2. test
   after: build
   test:run
     mocha
     e2e-test (also after: my-server:build)
   test:report
     coverage-report
```

Stages and bindings come from the config file that `--config-file` names. Without it, they come from the [plugin](#plugin) options in `nx.json`, or else from `lifecycle.json`. Bound targets and their other dependencies come from the project as Nx resolves it, after `targetDefaults` and `project.json`.

### Errors

The CLI exits with code 1, and prints a message naming the file and what to change, when:

- the config file is missing, isn't JSON, or doesn't match the schema;
- its stages and bindings can't work together, a stage depends on a name that is neither a stage nor a target of any project, or no project has a bound target;
- a `project.json` target or `package.json` script has the name of a lifecycle target;
- a project without a `project.json` has a bound target;
- a target of yours depends on an anchor or hook;
- `--cwd` doesn't exist, or is passed twice;
- `nx.json` or a `project.json` isn't valid, or can't be read.

Without `--write`, files out of date are an error too. The message lists each one, and ends with how to update them:

```
These files are out of date with the lifecycle config:
  /workspace/nx.json
  /workspace/packages/my-lib/project.json
To update them, run the same command with --write
```

The executor fails with the same messages, except that files are updated with `--no-check`.

## Upgrading to 2.0

The executor and the command only write files when asked to. Checking used to be the default only in CI, and is now the default everywhere, so a target or command that writes files on your machine fails there until it says to write. The plugin is unaffected, since it writes no files.

- With the executor, run it with `--no-check`, or set `"check": false`. `"unsafeCheckInCi": true` in its options, or in the config file, keeps the old default.
- With the command, add `--write`. For one command that writes on your machine and checks in CI, end it with `$(test -n "$CI" || echo --write)` in a POSIX shell. `--unsafe-check-in-ci` keeps the old default.

In CI, a run that doesn't say keeps checking, and one with `check: false`, `--no-check` or `--no-ci` keeps writing. The exception is `dryRun: true` (`--dry-run`) without `check`, which used to check in CI. It now lists the files it would write, and passes, so add `check: true` (`--check`) if CI relied on it.

The other changes in 2.0 are in [UPGRADING.md](https://github.com/JacobLey/leyman/blob/main/apps/nx-lifecycle/UPGRADING.md).

## Compared to alternatives

Without nx-lifecycle, `dependsOn` is written by hand in `targetDefaults` and each `project.json`. Adding a step between two existing ones then means editing every target that depended on the first, in every project that has it.

For a Turborepo workspace, use [turbo-lifecycle](https://www.npmjs.com/package/turbo-lifecycle), which writes the same stages into `turbo.json`.
