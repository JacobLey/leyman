# @leyman/nx-plugin

## 0.7.0

### Minor Changes

- 32d48f2: The `init` generator's `test` stage has a `fixtures` hook between `compile` and `run`, for a target that makes what the test suites read out of the compiled tests. Nothing of the plugin's is bound to it: bind your own target to `test:fixtures`.

## 0.6.6

### Patch Changes

- ac92083: `mocha-unit-test` and `mocha-integration-test` take their timeout from `MOCHA_TIMEOUT` (milliseconds) when it is set, and keep 2 and 10 seconds otherwise. Set it in CI to a value that only catches a hang, so a slow shared runner doesn't fail tests that are fine. The variable is an input of both targets. Run the `targets` executor to update `nx.json`.

## 0.6.5

### Patch Changes

- 9be6faf: `check-package` hashes `pnpm-workspace.yaml` and `pnpm-lock.yaml`: the catalog ranges `pnpm pack` writes, pnpm's peer exceptions, and the installed versions of the dependencies whose peer ranges it checks. A catalog bump or a moved peer exception reran nothing before, so a cached pass could hide a new problem.
- b5f6a89: The package generator starts a new package at `0.0.0`, the version of the placeholder that reserves its name on npm, so the first release is its changeset's rather than `0.0.1` published on the next push.
- 00d90e1: Update dependencies: @nx/devkit@24.1.1, nx@24.1.1
- 492312f: Update dependencies: ci-info@4.5.0, fast-equals@6.4.3, ignore@7.0.17, semver@7.8.6, yargs@18.2.1
- b15130a: `leyman-portable-coverage store` deletes the V8 coverage files c8 could report nothing from: those covering only Node.js builtins, and dependencies in `node_modules` without a source map. A test that starts a worker thread per case writes one file for each, which kept cached test results far larger than their coverage.

## 0.6.4

### Patch Changes

- 8f27b8b: - The test targets pass their `args` option, and arguments after `--` on the command line, to the test runner. Since 0.6.0 they reached `leyman-portable-coverage store` instead, which failed, so a test target with `args` (such as `--exit` for Mocha) always failed.
- 79b09f9: README: state the Nx and Node.js versions it supports, and that `nx sync` must run after the `package` generator to add the `tsconfig.json` references.
- Updated dependencies [a493b9b]
- Updated dependencies [14785de]
- Updated dependencies [b4c2335]
- Updated dependencies [c591f15]
- Updated dependencies [430bdb3]
- Updated dependencies [17aae4d]
- Updated dependencies [46bec35]
  - juniper-validator@0.8.1
  - juniper@2.10.1

## 0.6.3

### Patch Changes

- Updated dependencies [960e664]
- Updated dependencies [8a761cf]
- Updated dependencies [1dd48dc]
- Updated dependencies [a04a562]
- Updated dependencies [06df311]
  - juniper-validator@0.8.0
  - juniper@2.10.0

## 0.6.2

### Patch Changes

- 4de8746: - An unknown option fails naming it and the options its parent takes, e.g. `options/coverage/function is not an option. options/coverage takes: branches, functions, lines, statements`.
  - `init` installs `typescript` at the root as TypeScript 6 (`npm:@typescript/typescript6`). With TypeScript 7, every Nx command failed with `tsModule.readConfigFile is not a function`.
  - `init` fails, naming the range, when the workspace's `typescript` would install anything but TypeScript 6 at the root. Set the root's `devDependencies.typescript` to TypeScript 6.
  - `init` sets `pluginsConfig["@nx/js"].analyzeSourceFiles` to `false` in `nx.json`, so Nx reads dependencies from `package.json` alone.
  - The `package` generator points `types` at `./dist/index.d.ts`.
- Updated dependencies [4de8746]
- Updated dependencies [4de8746]
- Updated dependencies [4de8746]
- Updated dependencies [4de8746]
  - juniper@2.9.0
  - juniper-validator@0.7.0

## 0.6.1

### Patch Changes

- 9f3279d: Link the README's options schema by its GitHub URL, so the link works on npmjs.com.

## 0.6.0

### Minor Changes

- a4bbe9c: The test targets store their coverage with a placeholder for the workspace root, and `coverage-report` puts the current root back before checking it, so a test result restored from a cache built at another path (in CI, or another checkout) now reports the right coverage. Adds the `leyman-portable-coverage` bin that does this.

## 0.5.0

### Minor Changes

- 3cb8150: Update dependencies: @nx/devkit@24.0.5, nx@24.0.5

### Patch Changes

- Updated dependencies [754dbcc]
  - juniper@2.8.3

## 0.4.2

### Patch Changes

- bf92cac: The bins print their usage with `--help` and exit with code 2 on an argument they don't take, instead of ignoring it: `leyman-biome-format --help` used to format every file under the current directory.
- b6d5a6e: `check-package` is inferred for every package that isn't `private`, not only those with a `tsc` target, so a package of config files is checked too.
- 7459b09: `dependency-files` hashes a dependency's root `*.sql` files, so a schema a package exports for its dependents to load (for example with `import.meta.resolve`) invalidates their cached results when it changes.
- Updated dependencies [5d33e46]
- Updated dependencies [2da2f30]
  - juniper@2.8.2
  - juniper-validator@0.6.2

## 0.4.1

### Patch Changes

- ebb0dbb: Rewrite the README to introduce the package in plainer prose.
- Updated dependencies [9e82d20]
  - juniper@2.8.1
  - juniper-validator@0.6.1

## 0.4.0

### Minor Changes

- 58e4ed9: The `package` generator's `floor` option is now a Node.js version (`<major>.<minor>.<patch>`), written to `engines.node` as `>=<floor>`, and defaults to 22.12.0 instead of the major 22. `>=22` claimed Node.js 22.0.0, which can't `require()` the package's ES modules and where its tests can't run: 22.12.0 is the oldest version mocha and vitest start on. The major still picks the `node-<major>` catalog for `@types/node` and the support floor's tsconfig.

## 0.3.1

### Patch Changes

- 6c7c141: `leyman-coverage-report` leaves out a project nested inside the one it reports on (a directory with its own `project.json`), which has its own coverage. `--all` counted its files as uncovered.

## 0.3.0

### Minor Changes

- d20634b: `init` has pnpm link the skills the framework's packages ship for coding agents (`@leyman/configs`' principles, and those of `@leyman/eslint-config`, `mocha-chain` and `nx-lifecycle`): it approves them under `permissions` in `pnpm-workspace.yaml`, sets `skills.dirs` to `.agents/skills`, and links `.claude/skills` to `.agents/skills`. It no longer writes a `.claude/skills/principles/SKILL.md` pointing at the docs site, so the principles change with the installed version. Needs pnpm 12.11 or later to link; settings already there are left alone.

### Patch Changes

- Updated dependencies [ee0b74b]
  - juniper@2.8.0

## 0.2.0

### Minor Changes

- d9fb13b: `init` sets up all an empty workspace needs for a first package to pass `verify`: `@typescript/native` for `tsc`, a root `tsconfig.json`, a `.gitignore`, pnpm's `allowBuilds` for `nx` and `@swc/core`, check-package's `esm-only` profile, and nx-lifecycle without warnings for targets no project has yet. The generators take `@nx/*` plugins at the version of `nx`, and read ranges from the root `package.json` too.

## 0.1.0

### Minor Changes

- c36096d: First public release: an Nx plugin inferring the build, test, lint and package-check targets of TypeScript ESM packages from their files, a `targets` executor writing the same targets into `nx.json` and each `project.json`, an `init` generator (run by `nx add @leyman/nx-plugin`) setting a workspace up for it, and a `package` generator adding a package with its targets declared.
