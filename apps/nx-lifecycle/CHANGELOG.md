# nx-lifecycle

## 2.0.1

### Patch Changes

- d9d2b17: Update dependencies: `ignore@7.0.18`, `fast-equals@6.4.4` (each where the package uses it)

## 2.0.0

### Major Changes

- f1ca6f8: `nx-lifecycle explain --config-file x` explains that file when `nx.json` registers the plugin too. It used to be ignored, even if it didn't exist. Without the flag, `explain` still uses the options of the plugin, or else `lifecycle.json`.
- e7e6ae7: The executor and the command fail on a project that has a bound target but no `project.json`, such as one with only a `package.json`, and name both. The plugin already did. The project gets no stages, so `nx run-many -t build` used to pass without running the target. Add a `project.json` (`{}` is enough), and write the files again.
- bbf4ab3: `nx` and `@nx/devkit` are peer dependencies, for Nx 22, 23 and 24, rather than regular ones. nx-lifecycle now runs with the Nx of your workspace, where one on another version used to get a second Nx installed, which built the project graph for the plugin. Add `@nx/devkit` to the workspace root if it isn't there, at the same version as `nx`.
- 0002803: The command is only named `nx-lifecycle`. `lifecycle` is gone, both as a command of its own and in `nx-lifecycle lifecycle`. On npm, `lifecycle` is somebody else's package, and `npx lifecycle` downloads that one where nx-lifecycle isn't installed. Use `nx-lifecycle` in scripts and with `npx`.
- 0287ba1: The executor and the command fail on a `dependsOn` entry on an anchor or hook that they didn't write, such as `"dependsOn": ["build:run"]` in a `serve` target that isn't bound, and name its project and target. They used to delete it from the file, so the target ran without what it was told to wait for. Depend on the stage instead (`build`), or remove the entry.
- 9689f99: A binding whose target no project has fails, in the plugin, the executor and the command, where it was a warning. It is usually a typo, which leaves the target out of its stage. `allowUnusedBindings: true` (`--allow-unused-bindings`) accepts it, for bindings that cover targets projects add later. It replaces the plugin's `warnUnusedBindings: false`, which now fails and says so.
- bf85711: The executor and the command fail on a `dependsOn` entry of yours on a stage or hook that is no longer configured, and name its project and target. After renaming the stage `build` to `make`, they used to delete `"dependsOn": ["build"]` from a `serve` target, which then ran without waiting for anything. Depend on the new stage, or remove the entry.
- fa8ec23: The executor and the command fail on a `package.json` script with the name of a stage or hook, as the plugin does, where they used to warn. Nx runs the script instead of the stage. Rename the script and bind it to a hook, or list only the others in `nx.includedScripts` of that `package.json`, so Nx doesn't make it a target. The plugin's error now says that a script is the cause.
- 63f8628: The executor and the `nx-lifecycle` command only write files when asked to. A run without an option used to write on your machine. It now writes nothing there, and fails if `nx.json` or a `project.json` is out of date, with a message that ends with how to update them:
  
  ```sh
  nx-lifecycle --write                    # the command
  nx run workspace:lifecycle --no-check   # the executor, or "check": false in its options
  ```
  
  Checking used to be the default in CI and writing anywhere else, so the same target did different things on different machines. It now checks everywhere. In CI, a run without an option still checks, and `check: false`, `--no-check` and `--no-ci` still write. The exception is `dryRun: true` (`--dry-run`) without `check`, which used to check in CI and now lists the files it would write and passes. Add `check: true` (`--check`) if CI relied on it.
  
  For one command that writes on your machine and checks in CI, end it with `$(test -n "$CI" || echo --write)` in a POSIX shell. An executor's options can't do that, so it takes the new `"unsafeCheckInCi": true`, which brings back the old default, in the config file too. The command has it as `--unsafe-check-in-ci`. It fails together with `check`, `--write`, `--check` or `--ci`, and so do `--write` and `--check` together.
  
  The plugin is unaffected, since it writes no files.
- 04a424e: A stage that depends on a name that is neither a stage nor a target of any project, such as `biuld`, fails, in the plugin, the executor and the command. It was a warning, which with the Nx daemon only reached the daemon's log, while Nx ran nothing for the name. Correct the name, or remove it from the `dependsOn` of the stage.

### Patch Changes

- 672457c: A command given `--cwd` twice fails, instead of ignoring both and running in the current directory, where barrelify could rewrite every barrel. `parseCwd` took the array it got for an options object without a `cwd`, and now rejects with a `TypeError`.
  
  `barrelify` and `load-populate-files` also print a `--cwd` that doesn't exist without a stack trace.
- Updated dependencies [672457c]
- Updated dependencies [3a82294]
  - parse-cwd@2.1.7
  - lifecycle-planner@0.3.0

## 1.6.0

### Minor Changes

- faa2d37: Warn when a stage depends on a name that is neither a stage nor a target of any project, which Nx runs nothing for. The executor and CLI also warn when a `package.json` script has the name of a stage, as Nx runs the script instead, and no longer call a bound script or a target of another plugin a typo.
- 37d5d7a: Reject a stage with a field other than `hooks` and `dependsOn`. A misspelled `dependsOn` was ignored, so the stage didn't wait for anything.

### Patch Changes

- faa2d37: Take `check` and `dryRun` from the config file in the CLI, as the README says, unless a flag is given. The CLI ignored them and wrote the files.
- df8312f: Fail rather than erase a `project.json` target with the name of a stage or hook the first time the lifecycle is written, such as a `build` with its own `dependsOn` and `inputs`.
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

## 1.5.4

### Patch Changes

- 00d90e1: Update dependencies: @nx/devkit@24.1.1, nx@24.1.1
- 492312f: Update dependencies: ci-info@4.5.0, fast-equals@6.4.3, ignore@7.0.17, semver@7.8.6, yargs@18.2.1

## 1.5.3

### Patch Changes

- 33f3109: The CLI prints a message naming the file and what to change, without a stack trace, for a missing, unparsable or invalid config file, a `--cwd` that doesn't exist, an invalid or unreadable `nx.json` or `project.json`, and stages or bindings that clash. A missing config file was a bare `ENOENT`. `--check` lists every file out of date, rather than only the first. The executor fails with the same messages.
- f683e5e: README: correct where the executor looks for `lifecycle.json` by default (the workspace root, not the project root), and mention the config file's JSON Schema.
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

## 1.5.2

### Patch Changes

- Updated dependencies [960e664]
- Updated dependencies [8a761cf]
- Updated dependencies [1dd48dc]
- Updated dependencies [a04a562]
- Updated dependencies [06df311]
  - juniper-validator@0.8.0
  - juniper@2.10.0

## 1.5.1

### Patch Changes

- 4de8746: - Stage, hook and anchor targets declare no `outputs`, so a bound target no longer hashes its own project's last build through them and builds every change twice.
  - Files it writes are formatted with the workspace root's Biome or Prettier config, not the one found from the current directory.
  - A binding named after a stage or hook, or to a hook that doesn't exist, fails saying what to change; the latter lists the hooks it can name. A stage with hooks is called a "stage", not a "base hook".
  - The CLI's `--help` lists `--config-file` and `--dry-run` beside `--configFile` and `--dryRun`.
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

## 1.5.0

### Minor Changes

- 3cb8150: Update dependencies: @nx/devkit@24.0.5, nx@24.0.5

### Patch Changes

- 754dbcc: Bring the WHY file in line with its docs site page, which is now generated from it, and drop its centered header, contents list and horizontal rules.
- Updated dependencies [754dbcc]
  - haywire@2.0.9
  - juniper@2.8.3
  - unknown-error@0.2.3

## 1.4.2

### Patch Changes

- d3be6ec: Reject hook and stage names that generate the same target twice: a hook listed twice, a hook named `_` (which is the stage's anchor), or a stage named like another stage's target (`build:run` beside `build`'s hook `run`). Previously the later target silently replaced the earlier one, so a repeated hook depended on itself. Empty hook names are rejected too, and the schema now requires hooks to be unique, non-empty and not `_`.
- Updated dependencies [7951a62]
- Updated dependencies [76a52d7]
- Updated dependencies [67434a9]
- Updated dependencies [4fd0570]
- Updated dependencies [c2fe089]
- Updated dependencies [f7504e3]
- Updated dependencies [81ec46e]
- Updated dependencies [5d33e46]
- Updated dependencies [2da2f30]
- Updated dependencies [61f7f7d]
  - format-file@2.0.0
  - haywire@2.0.8
  - haywire-launcher@1.1.3
  - juniper@2.8.2
  - juniper-validator@0.6.2
  - parse-cwd@2.1.3

## 1.4.1

### Patch Changes

- 9c82c6d: Rewrite the README (and WHY file, where there is one) to introduce the problem before the package, in plainer prose.
- Updated dependencies [9e82d20]
- Updated dependencies [9c82c6d]
  - entry-script@4.2.2
  - format-file@1.3.2
  - haywire@2.0.7
  - haywire-launcher@1.1.2
  - juniper@2.8.1
  - juniper-validator@0.6.1
  - parse-cwd@2.1.2
  - unknown-error@0.2.2

## 1.4.0

### Minor Changes

- 92ce073: Ships a skill for coding agents, `skills/nx-lifecycle/SKILL.md`: how stages, hooks and bindings order the workspace's targets, how to see what runs, and how to add or override a target without breaking the wiring.

### Patch Changes

- Updated dependencies [ee0b74b]
  - juniper@2.8.0

## 1.3.0

### Minor Changes

- d60951e: The plugin takes `warnUnusedBindings: false`, to stay quiet about bindings no project defines the target of yet, such as a generator's full set.

## 1.2.2

### Patch Changes

- Updated dependencies [63ab973]
- Updated dependencies [8461cca]
- Updated dependencies [8461cca]
- Updated dependencies [8461cca]
  - format-file@1.3.0
  - juniper@2.7.0
  - juniper-validator@0.6.0
  - unknown-error@0.2.0
  - entry-script@4.2.0
  - parse-cwd@2.1.0

## 1.2.1

### Patch Changes

- bfd7e90: Update dependencies: nx@23.3.1, @nx/devkit@23.3.1
- Updated dependencies [e68963c]
- Updated dependencies [289e7fb]
  - format-file@1.2.0

## 1.2.0

### Minor Changes

- e33bc5e: The command is also installed as `nx-lifecycle`, matching the package name, and its help shows that name. `lifecycle` still works.

### Patch Changes

- 7e4c3b2: `homepage` points at the package's docs site page, which the README links too.
- 6c22e3d: Document the `lifecycle` command name, the `LifecyclePluginOptions` type, stage `dependsOn` entries and config errors, and the Nx version in the README.
- 24ce53b: Update dependencies: ignore@7.0.12, fast-equals@6.2.1
- Updated dependencies [dc1bbaa]
- Updated dependencies [4c6cc67]
- Updated dependencies [d940d01]
- Updated dependencies [067c8d0]
- Updated dependencies [bfbffcf]
- Updated dependencies [7e4c3b2]
- Updated dependencies [7bdadd1]
- Updated dependencies [1fab8f0]
- Updated dependencies [d1827b1]
- Updated dependencies [3bb3727]
- Updated dependencies [07bbb23]
- Updated dependencies [2939d32]
- Updated dependencies [772efd5]
- Updated dependencies [0fe6d69]
  - entry-script@4.1.2
  - haywire@2.0.4
  - parse-cwd@2.0.3
  - format-file@1.1.0
  - juniper@2.5.0
  - juniper-validator@0.5.1
  - haywire-launcher@1.1.1
  - unknown-error@0.1.1

## 1.1.4

### Patch Changes

- 9bc406f: Fix the `--config-file` help text of the CLI, which described populate-files' option.
- cba44d1: The executor skips projects without a `project.json` (e.g. inferred from a `package.json` alone), like the plugin, instead of failing to read it. A `project.json` or `nx.json` that isn't valid JSON now fails with `Failed to parse <path>`, like one that doesn't match the schema.
- dc71bca: The executor now fails when a `project.json` target with an `executor` or `command` has the name of a lifecycle target, instead of replacing it with an empty lifecycle target. `nx.json` `targetDefaults` already failed the same way, and the plugin already reported it.
- Updated dependencies [c610446]
- Updated dependencies [ba43b54]
- Updated dependencies [bec61e6]
- Updated dependencies [957ab53]
- Updated dependencies [107dea6]
- Updated dependencies [995c22e]
- Updated dependencies [4cbf98a]
- Updated dependencies [d0f37c4]
- Updated dependencies [9b900a2]
- Updated dependencies [acb9ae5]
- Updated dependencies [23a254b]
- Updated dependencies [a0d3c5e]
- Updated dependencies [c7c3599]
- Updated dependencies [b373765]
- Updated dependencies [27e43a1]
- Updated dependencies [052a681]
- Updated dependencies [837ee0a]
- Updated dependencies [99aae1e]
  - entry-script@4.1.1
  - format-file@1.0.3
  - haywire@2.0.2
  - haywire-launcher@1.1.0
  - juniper@2.4.1
  - juniper-validator@0.5.0

## 1.1.3

### Patch Changes

- Updated dependencies [5ab7f8a]
- Updated dependencies [b40f828]
- Updated dependencies [f4e6b21]
- Updated dependencies [3b797de]
- Updated dependencies [4598bf8]
- Updated dependencies [b56e9c4]
- Updated dependencies [c95506c]
  - haywire-launcher@1.0.3
  - haywire@2.0.1
  - juniper@2.4.0
  - juniper-validator@0.4.0

## 1.1.2

### Patch Changes

- b116870: `explain` prints the message of whatever its lookup throws, using [`unknown-error`](https://www.npmjs.com/package/unknown-error)'s `getErrorMessage`, instead of assuming an Error (which printed `undefined` for anything else).
- Updated dependencies [23a101a]
- Updated dependencies [e0f1654]
- Updated dependencies [2f23848]
- Updated dependencies [ab93f0e]
- Updated dependencies [753e513]
- Updated dependencies [0461679]
- Updated dependencies [981857a]
- Updated dependencies [20d431b]
- Updated dependencies [54037a8]
- Updated dependencies [2851c68]
- Updated dependencies [10e4fe6]
- Updated dependencies [f6c298e]
  - haywire@2.0.0
  - juniper@2.2.1
  - juniper-validator@0.3.0
  - unknown-error@0.1.0
  - format-file@1.0.2
  - haywire-launcher@1.0.2

## 1.1.1

### Patch Changes

- 113505a: The CLI collects its commands from a haywire list instead of registering each by hand. No change to commands or options.
- ddac689: Point the `$schema` example in the published JSON Schemas at `out/schema.json`, which exists, instead of `src/lifecycle/schema.json`, which doesn't.
- Updated dependencies [6fc113c]
- Updated dependencies [9469c47]
- Updated dependencies [ec5c0e6]
- Updated dependencies [04f66c2]
- Updated dependencies [1957cf8]
- Updated dependencies [d46a4d2]
- Updated dependencies [9562c45]
- Updated dependencies [d253201]
  - entry-script@4.1.0
  - haywire@1.1.1
  - juniper@2.2.0
  - juniper-validator@0.2.1
  - parse-cwd@2.0.2

## 1.1.0

### Minor Changes

- 9cdad1b: Add `nx-lifecycle explain <project> [stage]`, which prints a project's stages in the order they run, with their hooks, the bound targets the project declares, and the upstream projects of `^` dependencies.

### Patch Changes

- 07de8ec: Drop the `haywire` and `haywire-launcher` dependencies. The executor, CLI and plugin call their dependencies directly, with no behavior change.
- b1c6c12: `--dry-run` no longer formats out of date files, so it leaves the workspace untouched.
- 15f5262: Fix README links that were broken on npm: relative links (such as WHY files and sibling packages) are now absolute, table-of-contents anchors match their headings, LICENSE badges point at the right path, and `repository` now names the package's directory in the monorepo.
- ac478a2: Make the package easier to find and evaluate: a clearer npm description and keywords, and a README that opens with highlights and how it compares to alternatives.
- Updated dependencies [154d9b2]
- Updated dependencies [f8f3040]
- Updated dependencies [6e1b3d8]
- Updated dependencies [8d4d541]
- Updated dependencies [154d9b2]
- Updated dependencies [15f5262]
- Updated dependencies [ac478a2]
  - juniper@2.1.0
  - juniper-validator@0.2.0
  - entry-script@4.0.1
  - format-file@1.0.1
  - parse-cwd@2.0.1

## 1.0.0

### Major Changes

- eaae490: Increase node engine requirement

### Minor Changes

- 96fcf7d: Update dependencies: @nx/devkit@23.2.1, nx@23.2.1
- 2832537: Add an Nx plugin, `nx-lifecycle/plugin`, that infers lifecycle targets when Nx builds the project graph instead of writing them to `nx.json` and `project.json`. It checks the merged configuration, and fails if `targetDefaults` or `project.json` replace a bound target's lifecycle dependency.

### Patch Changes

- d489ee1: Update dependencies: globby to 16.1.1, ci-info to 4.4.0, @swc/helpers to 0.5.19
- 39dc670: Update dependencies: @nx/devkit@22.7.12, nx@22.7.12
- d327056: Swap internal validations to use juniper-validator
- a20b8a6: Fix exposing schema.json (available at `./out/schema.json`)
- 3651dbf: Rename haywire APIs to clearer, less overloaded names. This is a breaking change:
  
  | Before | After |
  |--------|-------|
  | `Factory` | `ContainerFactory` |
  | `createFactory()` / `module.toFactory()` | `createContainerFactory()` / `module.toContainerFactory()` |
  | `factory.register(id, instance)` | `containerFactory.bindInstance(id, instance)` |
  | `AsyncContainer` | `Container` |
  | `optimisticSingletonScope` / `optimisticRequestScope` | `eagerSingletonScope` / `eagerRequestScope` |
  | `supplierScope` | `isolatedRequestScope` |
  | `withGenerator()` / `withAsyncGenerator()` / `withConstructorGenerator()` | `withFactory()` / `withAsyncFactory()` / `withConstructorFactory()` |
  | `id.lateBinding()` / `LateBinding<T>` / `id.annotations.lateBinding` | `id.deferred()` / `Deferred<T>` / `id.annotations.deferred` |
  
  `haywire-launcher` now requires the renamed `Container` type.
- 26663c7: Load the executor as ES modules directly, dropping the `common-proxy` and `nx-plugin-handler` dependencies. Accept `{ "target": ..., "projects": [...] }` entries in a stage's `dependsOn`, which the schema wrongly rejected.
- 26d3081: Name the offending dependency and suggest a fix when a stage depends on another stage's hook. Warn about bindings that no project declares. Describe `$schema` in the generated JSON schema.
- 2ae16b8: Update READMEs to be more agent friendly
- 6a6633f: Update dependencies: @swc/helpers@0.5.23, @types/sinon@21.0.1, ajv@8.20.0, fast-equals@6.0.4, globby@16.2.4, mocha@11.8.0, prettier@3.9.9, sinon@21.1.2, uint8array-extras@1.6.0, yargs@18.2.0
- Updated dependencies [a87d16e]
- Updated dependencies [d327056]
- Updated dependencies [bb9d03d]
- Updated dependencies [543c387]
- Updated dependencies [9221852]
- Updated dependencies [3651dbf]
- Updated dependencies [f8cdb0e]
- Updated dependencies [48e4571]
- Updated dependencies [eaae490]
- Updated dependencies [2ae16b8]
- Updated dependencies [b87bd62]
- Updated dependencies [935f6ae]
- Updated dependencies [6a6633f]
  - format-file@1.0.0
  - juniper-validator@0.1.0
  - haywire@1.0.0
  - haywire-launcher@1.0.0
  - entry-script@4.0.0
  - parse-cwd@2.0.0
  - juniper@2.0.0

## 0.2.1

### Patch Changes

- e59da43: Remove references to archived packages
- 235c248: Expose schema as uri-reference
- f51f869: Import Ajv2020 directly instead of parsing default export
- 9694f33: Bump dependencies
- Updated dependencies [a389e60]
- Updated dependencies [2dfcf0d]
- Updated dependencies [f51f869]
- Updated dependencies [9694f33]
  - common-proxy@0.1.3
  - format-file@0.1.5
  - haywire-launcher@0.1.11
  - default-import@2.0.8
  - entry-script@3.0.9
  - haywire@0.1.8
  - nx-plugin-handler@0.2.1
  - juniper@1.2.5
  - parse-cwd@1.1.2

## 0.2.0

### Minor Changes

- 0f55ca6: Move nx devkit to peer dependencies

### Patch Changes

- 282a5b7: Bump license version
- 75d9ae4: Migrate to using per-package eslint CLI instead of Nx plugin
- Updated dependencies [1ad9f51]
- Updated dependencies [0f55ca6]
- Updated dependencies [282a5b7]
- Updated dependencies [75d9ae4]
  - nx-plugin-handler@0.2.0
  - haywire-launcher@0.1.10
  - default-import@2.0.7
  - common-proxy@0.1.2
  - entry-script@3.0.8
  - format-file@0.1.4
  - parse-cwd@1.1.1
  - haywire@0.1.7
  - juniper@1.2.4

## 0.1.1

### Patch Changes

- Updated dependencies [5c09944]
  - common-proxy@0.1.1
  - juniper@1.2.3
  - default-import@2.0.6
  - entry-script@3.0.7
  - format-file@0.1.3
  - haywire@0.1.6
  - haywire-launcher@0.1.9
  - nx-plugin-handler@0.1.1
  - parse-cwd@1.1.0

## 0.1.0

### Minor Changes

- 83964af: Add CLI version of plugin
- f531fa5: Refactor to re-use method for CLI, support loading config from file

### Patch Changes

- 18cfe17: Add dev dependency on pnpm-dedicated-lockfile
- 875d420: Use plugin handler in commonjs
- efd163f: Remove local files from publishing
- 77e247b: Pre-bind property internally
- 3e72e79: Bump container-level dependencies
- 37b2ec5: Move from nx-tsc to swc + tsc CLI
- 4c71310: Use native import to load package.json
- 36d1c12: Bump dependencies
- Updated dependencies [066d66b]
- Updated dependencies [32f4953]
- Updated dependencies [18cfe17]
- Updated dependencies [2c49726]
- Updated dependencies [b086047]
- Updated dependencies [0ff2dac]
- Updated dependencies [687a26a]
- Updated dependencies [b69df1e]
- Updated dependencies [9ad3555]
- Updated dependencies [f7ad651]
- Updated dependencies [0de94ee]
- Updated dependencies [efd163f]
- Updated dependencies [3e72e79]
- Updated dependencies [19244cd]
- Updated dependencies [f5ed1b6]
- Updated dependencies [37b2ec5]
- Updated dependencies [36d1c12]
- Updated dependencies [25d162d]
  - juniper@1.2.3
  - nx-plugin-handler@0.1.0
  - haywire-launcher@0.1.9
  - default-import@2.0.5
  - common-proxy@0.1.0
  - entry-script@3.0.7
  - format-file@0.1.3
  - parse-cwd@1.1.0
  - haywire@0.1.6

## 0.0.10

### Patch Changes

- e718f38: Update dependencies
- Updated dependencies [e718f38]
- Updated dependencies [a7248af]
  - nx-plugin-handler@0.0.9
  - default-import@2.0.4
  - common-proxy@0.0.7
  - format-file@0.1.2
  - haywire@0.1.5
  - juniper@1.2.2

## 0.0.9

### Patch Changes

- 57f2da8: Bump pnpm + nx versions
- Updated dependencies [57f2da8]
- Updated dependencies [f04c4fe]
  - nx-plugin-handler@0.0.8
  - common-proxy@0.0.6
  - format-file@0.1.1
  - juniper@1.2.1
  - default-import@2.0.3
  - haywire@0.1.4

## 0.0.8

### Patch Changes

- 4e564e5: Bump Nx version
- 19d5289: Fix missing test assertions
- bcd9e61: Bump dependencies
- 1387a8c: Bump sonarjs eslint and fix/ignore issues
- Updated dependencies [4e564e5]
- Updated dependencies [19d5289]
- Updated dependencies [784035c]
- Updated dependencies [bcd9e61]
- Updated dependencies [cbb9ef5]
- Updated dependencies [24d8e87]
- Updated dependencies [1387a8c]
- Updated dependencies [c4af482]
  - nx-plugin-handler@0.0.7
  - haywire@0.1.4
  - default-import@2.0.3
  - common-proxy@0.0.5
  - format-file@0.1.0
  - juniper@1.2.1

## 0.0.7

### Patch Changes

- 3b3f77f: Bump dependencies
- 3285cb6: Bump biome version
- 806edcb: Bump Nx Version
- bef3833: Bump Nx+pnpm, remove unnecessary non-null assertions
- 9b58c82: Bump typescript version
- 8d18262: Update dependencies
- Updated dependencies [3b3f77f]
- Updated dependencies [3285cb6]
- Updated dependencies [1489f68]
- Updated dependencies [7d6f471]
- Updated dependencies [806edcb]
- Updated dependencies [bef3833]
- Updated dependencies [9b58c82]
- Updated dependencies [8d18262]
- Updated dependencies [231acc9]
- Updated dependencies [ff72123]
  - nx-plugin-handler@0.0.6
  - default-import@2.0.2
  - common-proxy@0.0.4
  - format-file@0.0.8
  - haywire@0.1.3
  - juniper@1.2.0

## 0.0.6

### Patch Changes

- 1de1659: Omit CHANGELOG from publish
- 725510a: Include npmignore ignore file
- Updated dependencies [1de1659]
- Updated dependencies [725510a]
  - juniper@1.1.12
  - common-proxy@0.0.3
  - default-import@2.0.1
  - format-file@0.0.7
  - haywire@0.1.2
  - nx-plugin-handler@0.0.5

## 0.0.5

### Patch Changes

- Updated dependencies [2bef161]
  - default-import@2.0.0
  - juniper@1.1.11
  - format-file@0.0.6

## 0.0.4

### Patch Changes

- Updated dependencies [c5b98b0]
  - default-import@1.1.7
  - juniper@1.1.11
  - format-file@0.0.6

## 0.0.3

### Patch Changes

- Updated dependencies
  - haywire@0.1.1
  - format-file@0.0.6
  - nx-plugin-handler@0.0.4
  - juniper@1.1.11
  - default-import@1.1.6

## 0.0.2

### Patch Changes

- 31f81fa: Internal dependency updates
- 689ef38: Add README
- 3e7ee18: Dependency bumps
- f6a4729: Update year in LICENSE
- 9c786d0: Update dependencies
- Updated dependencies [3dc29d2]
- Updated dependencies [31f81fa]
- Updated dependencies [3e7ee18]
- Updated dependencies [f6a4729]
- Updated dependencies [cab8478]
- Updated dependencies [c2c0990]
- Updated dependencies [9c786d0]
- Updated dependencies [5984ed5]
  - haywire@0.1.0
  - juniper@1.1.11
  - common-proxy@0.0.2
  - default-import@1.1.6
  - format-file@0.0.5
  - nx-plugin-handler@0.0.3
