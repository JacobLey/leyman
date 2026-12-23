---
description: The nx-lifecycle command line, to run the executor's sync and explain a project's stages, and the errors it reports.
---

# CLI

The package installs an `nx-lifecycle` command.

Every command takes `--cwd`, the directory other paths are resolved from (default `.`).

## `nx-lifecycle`

The default command. Checks the lifecycle targets in `nx.json` and every `project.json`, or with `--write` writes them, like the [executor](/packages/nx-lifecycle/guides/executor). Configuration comes from a config file; it can't be passed inline.

```sh
npx nx-lifecycle --config-file ./my-lifecycle.json --write   # write the files
npx nx-lifecycle --config-file ./my-lifecycle.json           # fail if any is out of date
```

| Flag                      | Type      | Default                                 | Description                                                                                                                                       |
| ------------------------- | --------- | --------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------- |
| `--config-file`           | `string`  | `lifecycle.json`                        | Config file with `stages` and `bindings`.                                                                                                         |
| `--write`                 | `boolean` | `false`                                 | Write the files. Without it, nothing is written, and the command fails if any file is out of date.                                                |
| `--check`, `--ci`         | `boolean` | `true`, unless `--write` or `--dry-run` | Write nothing, and fail if any file is out of date. `--no-check` and `--no-ci` are the same as `--write`. Fails together with `--write`.          |
| `--unsafe-check-in-ci`    | `boolean` | `false`                                 | Check in CI, as [ci-info](https://www.npmjs.com/package/ci-info) detects it, and write anywhere else. Fails together with any of the flags above. |
| `--dry-run`               | `boolean` | `false`                                 | List the files that would be written, without writing them or failing, unless `--check` is given.                                                 |
| `--allow-unused-bindings` | `boolean` | `false`                                 | Accept a binding whose target no project has.                                                                                                     |

`check`, `unsafeCheckInCi`, `dryRun` and `allowUnusedBindings` in the config file are the defaults of these flags, and the flags win: `--write` writes even if the file has `check: true`.

For one command that writes on your machine and checks in CI, add `--write` only when `CI` is empty. In a POSIX shell:

```sh
nx-lifecycle --config-file ./my-lifecycle.json $(test -n "$CI" || echo --write)
```

## `explain`

Prints what runs, in which order, for the stages of a project: each stage after the stages it depends on, its hooks, and the bound targets the project declares. A `^` dependency lists the upstream projects it runs.

```sh
npx nx-lifecycle explain <project> [stage]
```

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

| Argument        | Description                                                                                       |
| --------------- | ------------------------------------------------------------------------------------------------- |
| `project`       | Required. Name of the Nx project.                                                                 |
| `stage`         | Only this stage, and the stages it runs after.                                                    |
| `--config-file` | Config file to explain. Defaults to the plugin options in `nx.json`, or else to `lifecycle.json`. |

Stages and bindings come from the config file that `--config-file` names. Without it, they come from the plugin options in `nx.json`, or else from `lifecycle.json`. Bound targets and their other dependencies come from the project as Nx resolves it, after `targetDefaults` and `project.json`.

## Errors

The CLI exits with code 1, and prints a message naming the file and what to change, when:

- the config file is missing, isn't JSON, or doesn't match the schema;
- its stages and bindings can't work together, a stage depends on a name that is neither a stage nor a target of any project, or no project has a bound target;
- a `project.json` target or `package.json` script has the name of a lifecycle target;
- a project without a `project.json` has a bound target;
- a target of yours depends on an anchor or hook, or on a stage that is no longer configured;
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
