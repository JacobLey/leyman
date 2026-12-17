# turbo-lifecycle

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
