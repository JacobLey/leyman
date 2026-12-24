# turbo-lifecycle

## 0.3.0

### Minor Changes

- 6b31fc1: `turbo.json` is only written with the new `--write` flag. A command without it used to write on your machine. It now writes nothing there, and fails if a file is out of date with `lifecycle.json`, with a message that ends with how to write it. Add `--write`:
  
  ```sh
  turbo-lifecycle --write
  ```
  
  Checking used to be the default in CI and writing anywhere else, so the same command did different things on different machines. It now checks everywhere. In CI, a command without a flag still checks, and `--no-check` and `--no-ci` still write. The exception is `--dry-run` without `--check`, which used to check in CI and now prints which files would change and passes. Add `--check` if CI relied on it. `--write` fails together with `--check` or `--ci`.
  
  For one command that writes on your machine and checks in CI, end it with `$(test -n "$CI" || echo --write)` in a POSIX shell.
- de3df9d: A `dependsOn` entry of yours on an anchor or hook, such as `"dependsOn": ["build:run"]` in a `serve` task that isn't bound, now fails, naming the task and file. So does one on a stage that is no longer in `lifecycle.json`. turbo-lifecycle used to delete such entries, so the task ran without what it was told to wait for. Depend on the stage instead (`build`), or remove the entry. Entries that an earlier run deleted are gone, so check for tasks that lost a dependency they need.

### Patch Changes

- Updated dependencies [672457c]
- Updated dependencies [3a82294]
  - parse-cwd@2.1.7
  - lifecycle-planner@0.3.0

## 0.2.0

### Minor Changes

- 57730e1: Warn about a binding whose task isn't a script of any package, which Turborepo runs nothing for.
- 37d5d7a: Reject a stage with a field other than `hooks` and `dependsOn`. A misspelled `dependsOn` was ignored, so the stage didn't wait for anything.

### Patch Changes

- Updated dependencies [995ec74]
- Updated dependencies [1352b39]
- Updated dependencies [7990397]
- Updated dependencies [3e30fd0]
- Updated dependencies [e9642f5]
- Updated dependencies [d5ec540]
- Updated dependencies [0df48a1]
- Updated dependencies [f70904d]
- Updated dependencies [9e1eba2]
- Updated dependencies [d06bf4a]
- Updated dependencies [f55f74e]
- Updated dependencies [1687477]
- Updated dependencies [1a96250]
- Updated dependencies [52f62cb]
- Updated dependencies [6cd853b]
- Updated dependencies [291197d]
- Updated dependencies [e03c6e2]
- Updated dependencies [df31f19]
- Updated dependencies [4a93d79]
- Updated dependencies [d753bd7]
- Updated dependencies [6cd853b]
- Updated dependencies [32886fc]
- Updated dependencies [08ad5b0]
- Updated dependencies [130368c]
- Updated dependencies [29fffc5]
- Updated dependencies [8811a78]
- Updated dependencies [19f2d1e]
- Updated dependencies [611118b]
- Updated dependencies [37cc2eb]
- Updated dependencies [eba7dbd]
- Updated dependencies [c6ffeeb]
- Updated dependencies [eb8a8f5]
- Updated dependencies [725e28b]
- Updated dependencies [611118b]
- Updated dependencies [003aa0b]
- Updated dependencies [caaddd0]
- Updated dependencies [9128617]
- Updated dependencies [725e28b]
- Updated dependencies [d138b73]
- Updated dependencies [fd1f46b]
- Updated dependencies [37d5d7a]
- Updated dependencies [990f7f7]
- Updated dependencies [a8a2616]
  - haywire@2.1.0
  - juniper@2.11.0
  - unknown-error@0.3.0
  - juniper-validator@0.8.2
  - format-file@2.2.0
  - parse-cwd@2.1.6
  - entry-script@4.4.0
  - lifecycle-planner@0.2.0

## 0.1.3

### Patch Changes

- 492312f: Update dependencies: ci-info@4.5.0, fast-equals@6.4.3, ignore@7.0.17, semver@7.8.6, yargs@18.2.1

## 0.1.2

### Patch Changes

- 9d26ffc: README: say that `--no-check` writes the files in CI.
- Updated dependencies [a493b9b]
- Updated dependencies [14785de]
- Updated dependencies [a4f30be]
- Updated dependencies [5093e4b]
- Updated dependencies [34563a8]
- Updated dependencies [f320aa7]
- Updated dependencies [3eeb525]
- Updated dependencies [b4c2335]
- Updated dependencies [c591f15]
- Updated dependencies [82b90d4]
- Updated dependencies [807b5f9]
- Updated dependencies [4eacba9]
- Updated dependencies [05047cd]
- Updated dependencies [92fa10e]
- Updated dependencies [2c2ec8a]
- Updated dependencies [430bdb3]
- Updated dependencies [17aae4d]
- Updated dependencies [09fde77]
- Updated dependencies [5710406]
- Updated dependencies [374867b]
- Updated dependencies [46bec35]
  - juniper-validator@0.8.1
  - haywire@2.0.11
  - entry-script@4.3.1
  - format-file@2.1.1
  - haywire-launcher@1.1.5
  - juniper@2.10.1
  - lifecycle-planner@0.1.1
  - parse-cwd@2.1.5
  - unknown-error@0.2.5

## 0.1.1

### Patch Changes

- Updated dependencies [960e664]
- Updated dependencies [8a761cf]
- Updated dependencies [1dd48dc]
- Updated dependencies [a04a562]
- Updated dependencies [06df311]
  - juniper-validator@0.8.0
  - juniper@2.10.0

## 0.1.0

### Minor Changes

- 4de8746: - First release: a CLI that writes lifecycle stages, hooks and bindings from `lifecycle.json` into Turborepo's `turbo.json` files, as a task per stage and hook, adding each bound task's hook to its `dependsOn`.
  - Edits keep comments, generated tasks the config no longer has are removed, and `--check` (the default in CI) fails when the files are out of date.
  - `turbo-lifecycle explain <package> [stage]` prints a package's stages in the order they run, with its tasks in each hook and their dependencies, from Turborepo's dry run.

### Patch Changes

- Updated dependencies [4de8746]
- Updated dependencies [4de8746]
- Updated dependencies [4de8746]
- Updated dependencies [4de8746]
- Updated dependencies [4de8746]
- Updated dependencies [4de8746]
- Updated dependencies [4de8746]
- Updated dependencies [4de8746]
- Updated dependencies [4de8746]
- Updated dependencies [4de8746]
- Updated dependencies [4de8746]
- Updated dependencies [4de8746]
  - entry-script@4.3.0
  - format-file@2.1.0
  - haywire-launcher@1.1.4
  - haywire@2.0.10
  - juniper@2.9.0
  - juniper-validator@0.7.0
  - lifecycle-planner@0.1.0
  - parse-cwd@2.1.4
  - unknown-error@0.2.4
