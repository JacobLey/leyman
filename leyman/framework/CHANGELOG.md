# @leyman/framework

## 0.4.1

### Patch Changes

- a4f8517: The `ci` check finds a module of Dagger 1.0, whose config is `dagger.toml` and `dagger-module.toml` rather than `dagger.json`.

## 0.4.0

### Minor Changes

- cd50a54: `leyman-framework audit` says which file it can't use, and what is wrong with it, without a stack trace: invalid JSON or YAML, a `packages` that isn't a list, a `--cwd` with no `package.json`, or npm's registry out of reach. An invalid `pnpm-workspace.yaml` is refused too, where it used to be read as far as it went, which could report a tier the repository doesn't meet. `audit()` rejects with the new `AuditError` for each.

### Patch Changes

- Updated dependencies [725e28b]
- Updated dependencies [611118b]
- Updated dependencies [725e28b]
  - entry-script@4.4.0

## 0.3.2

### Patch Changes

- 492312f: Update dependencies: ci-info@4.5.0, fast-equals@6.4.3, ignore@7.0.17, semver@7.8.6, yargs@18.2.1

## 0.3.1

### Patch Changes

- 7c42f54: README: state the exact Node.js version it supports (22.12).
- 46bec35: `package.json` `types` names the declaration file (`.d.ts`), rather than the JavaScript file beside it. TypeScript resolved both to the same declarations, so nothing changes for consumers.
- Updated dependencies [5093e4b]
- Updated dependencies [4eacba9]
- Updated dependencies [46bec35]
  - entry-script@4.3.1

## 0.3.0

### Minor Changes

- 4de8746: - A check that finds nothing to check is reported as skipped, with the reason, rather than passing: `versions`, `eslint-config`, `check-package`, `tsconfig`, `coverage` and `images-pinned`. A skipped check still doesn't hold its tier back.
  - `images-pinned` also reads the `image` of each `devcontainer.json`.

### Patch Changes

- 4de8746: - The `coverage` check reads every config c8 reads (`.c8rc`, `.c8rc.json`, `.nycrc`, `.nycrc.json` and `package.json`'s `c8` key), at the workspace root and each directory down to a package, so a root `.c8rc` lowering a threshold fails.
- Updated dependencies [4de8746]
  - entry-script@4.3.0

## 0.2.0

### Minor Changes

- 8fd126f: The `versions` check compares each installed framework package with the version `pnpm update --latest` would install today, rather than npm's `latest`. While `minimumReleaseAge` in `pnpm-workspace.yaml` (1440 minutes when unset, pnpm's default) holds `latest` back, that is the newest version old enough, chosen as pnpm 12 chooses it, and `minimumReleaseAgeExclude` is respected. A repository with the recommended 7-day setting no longer fails tier 1 for a week after each release. A `minimumReleaseAge` or `minimumReleaseAgeExclude` that pnpm rejects is reported as the check's problem.
  
  **Breaking:** the check needs publish dates, so the API changed:
  
  - `audit({ latestVersion })` is now `audit({ packument })`: a function from a package name to its packument (`Packument`: `dist-tags`, `versions` and `time`), or `undefined` when npm has none. `packument: false` skips the check, as `latestVersion: false` did.
  - `npmLatestVersion(name)` is replaced by `npmPackument(name)`, which reads the full packument from npm's registry.
  - `audit()` also takes `now`, in milliseconds since the epoch (default `Date.now()`), which `minimumReleaseAge` counts back from.
  
  To migrate, pass `npmPackument` (or your own packument function) where you passed `npmLatestVersion`, and `packument: false` where you passed `latestVersion: false`. The CLI is unchanged.

### Patch Changes

- 181f9c2: The `versions` check orders versions by semver precedence, so a prerelease counts as older than its release (`1.0.0-next.1` installed with `1.0.0` on npm is now reported), and prerelease identifiers compare as semver says rather than as text.

## 0.1.1

### Patch Changes

- ebb0dbb: Rewrite the README to introduce the package in plainer prose.
- Updated dependencies [9e82d20]
  - entry-script@4.2.2

## 0.1.0

### Minor Changes

- 147ce12: First release: `leyman-framework audit` reports which of the four adoption tiers a repository meets, with the fix for each gap, and the package ships a `framework-audit` skill for a coding agent to make the judgment calls no script can.
