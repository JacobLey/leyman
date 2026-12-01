---
"turbo-lifecycle": minor
---

- First release: a CLI that writes lifecycle stages, hooks and bindings from `lifecycle.json` into Turborepo's `turbo.json` files, as a task per stage and hook, adding each bound task's hook to its `dependsOn`.
- Edits keep comments, generated tasks the config no longer has are removed, and `--check` (the default in CI) fails when the files are out of date.
- `turbo-lifecycle explain <package> [stage]` prints a package's stages in the order they run, with its tasks in each hook and their dependencies, from Turborepo's dry run.
