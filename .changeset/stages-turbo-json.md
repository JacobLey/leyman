---
"turbo-lifecycle": minor
---

First release: a command line tool that reads lifecycle stages, hooks and bindings from `lifecycle.json` and writes them into a Turborepo `turbo.json`, as a task per stage and hook, each depending on the one before it and on the tasks bound to it. Bound tasks get the hook before their own added to their `dependsOn`, in the root `turbo.json` (including `pkg#task` entries) and in package `turbo.json` files that set their own. Edits change only the entries they need to, keeping comments elsewhere, generated tasks that the config no longer has are removed, and `--check` (the default in CI) fails when the files are out of date. `turbo-lifecycle explain <package> [stage]` prints a package's stages in the order they run, with the tasks the package runs in each hook, their other dependencies and the upstream packages behind a `^` dependency, read from Turborepo's own dry run.
