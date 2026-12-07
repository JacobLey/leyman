# turbo-lifecycle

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
