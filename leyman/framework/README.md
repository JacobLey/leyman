<div style="text-align:center">

# @leyman/framework

Audits how much of the leyman framework a repository has adopted, tier by tier, with the fix for each gap.

[![npm package](https://badge.fury.io/js/@leyman%2Fframework.svg)](https://www.npmjs.com/package/@leyman/framework)
[![License](https://img.shields.io/npm/l/@leyman/framework.svg)](https://github.com/JacobLey/leyman/blob/main/leyman/framework/LICENSE)

</div>

The leyman framework is the setup of the [leyman](https://github.com/JacobLey/leyman) monorepo, split into four [adoption tiers](https://jacobley.github.io/leyman/framework/adoption) that another repository can take one at a time: checks, shared configs, the Nx plugin and lifecycle, and the devcontainer, CI and skills.

`@leyman/framework` audits a repository against those tiers. It runs one set of checks for each tier and reports the highest tier the repository meets, and each failed check says what failed, where, and how to fix it. It only reads the repository's files and needs nothing installed, so it can audit a repository that hasn't adopted anything yet.

Some parts of a repository need judgment that a script can't make, such as its package design, READMEs, comments, tests and versions. For those, the package ships a skill that has a coding agent audit the repository against the [principles](https://jacobley.github.io/leyman/framework/principles).

## Contents

- [Install](#install)
- [Example](#example)
- [CLI](#cli)
- [Checks](#checks)
- [The agent audit](#the-agent-audit)
- [API](#api)

## Install

Run it without installing:

```sh
pnpm dlx @leyman/framework audit
```

Or install it, to fail CI below a tier:

```sh
pnpm add -D @leyman/framework
```

ESM only, Node.js 22.12 or newer.

## Example

```text
$ pnpm dlx @leyman/framework audit
Audit of /home/me/my-workspace

Tier 1: Checks
  ✓ Each TypeScript package lints with @leyman/eslint-config
  ✓ Each public TypeScript package runs check-package
  ✓ The framework packages installed are the latest versions pnpm's minimumReleaseAge allows
...
Tier 4: Devcontainer, CI and skills
  ✗ A devcontainer defines the toolchain
      No .devcontainer/devcontainer.json
    Fix: Copy the devcontainer with the fork manifest: see https://jacobley.github.io/leyman/framework/adoption#_4-devcontainer-ci-and-skills
...
Meets tier 3: Nx plugin and lifecycle.
```

## CLI

```sh
leyman-framework audit [--cwd <root>] [--offline] [--tier <1-4>]
```

| Option      | Default | Description                                                      |
| ----------- | ------- | ---------------------------------------------------------------- |
| `--cwd`     | `.`     | Root of the repository: the directory with its `package.json`.   |
| `--offline` | `false` | Skip the versions check, the only one that reads npm's registry. |
| `--tier`    | —       | Exit with 1 unless the repository meets this tier.               |

Without `--tier` it exits with 0 whatever it finds, so the report is for reading. It exits with 1 when it can't audit: there is no `package.json` in `--cwd`, a file it reads is malformed, or npm's registry can't be reached. The error names the file.

## Checks

A tier is met when every check of it, and of each tier before it, passes. A check that finds nothing of what it checks is skipped rather than passed, and the report shows why (`- <check> (skipped: <reason>)`): no package with a `tsconfig.json`, no framework package installed (as in a fresh clone), nothing that runs c8, or no image in `.devcontainer`. A skipped check doesn't hold its tier back. A repository with no workaround to note passes `workarounds`, since that is what it asks for.

| Tier | Check           | Passes when                                                                                                                                                                                                                                   |
| ---- | --------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1    | `eslint-config` | Each package with a `tsconfig.json` has an `eslint.config.js`, its own or the root's, that uses `@leyman/eslint-config`.                                                                                                                      |
| 1    | `check-package` | Each public package with a `tsconfig.json` runs `check-package`: a `check-package` target in its `project.json`, or a script.                                                                                                                 |
| 1    | `versions`      | Each of the framework's packages installed, at the root or in a package, is no older than what `pnpm update --latest` would install today. Skipped when none is installed.                                                                    |
| 2    | `tsconfig`      | Each package's `tsconfig.json` extends `@leyman/configs`, which the package installs. A published package with an `engines.node` floor extends that floor's `tsconfig.node-<major>.json`.                                                     |
| 2    | `biome`         | The root `biome.json` extends `@leyman/configs/biome.base.json`.                                                                                                                                                                              |
| 2    | `coverage`      | No `.c8rc`, `.c8rc.json`, `.nycrc`, `.nycrc.json` or `package.json` `c8` that c8 reads (at the root, in a package or between them), nor `@leyman/nx-plugin`'s `coverage` option, lowers a threshold below 100% or turns `check-coverage` off. |
| 3    | `nx-plugin`     | `nx.json` has the `@leyman/nx-plugin` plugin, or a project runs its targets executor.                                                                                                                                                         |
| 3    | `lifecycle`     | `nx.json` has the `nx-lifecycle/plugin` plugin, or a project has a `lifecycle.json` for its executor.                                                                                                                                         |
| 3    | `inject`        | `pnpm-workspace.yaml` sets `injectWorkspacePackages: true` and `dedupeInjectedDeps: false`.                                                                                                                                                   |
| 3    | `project-json`  | Each package declares targets in its `project.json`.                                                                                                                                                                                          |
| 4    | `devcontainer`  | `.devcontainer/devcontainer.json` exists.                                                                                                                                                                                                     |
| 4    | `images-pinned` | Each image a `.devcontainer` `devcontainer.json`, Dockerfile or Compose file uses is pinned by `@sha256:` digest, after `ARG` defaults are substituted.                                                                                       |
| 4    | `ci`            | There is a Dagger module and a GitHub Actions workflow.                                                                                                                                                                                       |
| 4    | `workarounds`   | Each patch, override, package extension and peer rule in `pnpm-workspace.yaml` has a comment, above it or above the run of entries it belongs to. None are in `package.json`, which can't hold one.                                           |
| 4    | `agents`        | `AGENTS.md` exists, `CLAUDE.md` is a link to it, `.agents/skills` has a skill, and `.claude/skills` is a link to `../.agents/skills`.                                                                                                         |

The packages are those `pnpm-workspace.yaml` (or `package.json` `workspaces`) lists, or the root package in a repository of one.

What `pnpm update --latest` installs is npm's `latest`, unless `minimumReleaseAge` in `pnpm-workspace.yaml` holds it back: then it is the newest version old enough, chosen as pnpm 12 chooses it. Unset or `null`, that setting is 1440 minutes, pnpm's default, and `0` turns it off. The packages and versions `minimumReleaseAgeExclude` names count as old enough, and so does every version of a package whose packument has no publish times, as pnpm warns and installs `latest`. A value of either setting that pnpm refuses to run with is the check's problem.

## The agent audit

The package ships a skill, `skills/framework-audit/SKILL.md`, for a coding agent to run in the repository. It starts with this CLI, then checks what needs judgment against the principles, and reports each finding with the principle it misses. The CLI prints the skill's path. With the package installed, pnpm links it into the agent's skills once you approve it (`pnpm approve`); otherwise point the agent at it.

## API

```ts
import { audit, formatReport } from '@leyman/framework';

const report = await audit({ cwd: '/path/to/repo' });
if (report.tier < 2) {
    console.log(formatReport(report, 'skills/framework-audit/SKILL.md'));
}
```

### `audit(options?)`

Runs every check, and resolves to an `AuditReport`: the `root` audited, the `tier` met (`0` to `4`), and `checks`, each with its `id`, `tier`, `title`, `fix`, `problems` (empty when it passes) and `skipped` (why it didn't run, or that it found nothing to check). Rejects with an `AuditError` when the root has no `package.json`, a file a check reads is malformed, or npm's registry can't be reached (pass `packument: false` to leave it out).

| Option      | Default         | Description                                                                                                                              |
| ----------- | --------------- | ---------------------------------------------------------------------------------------------------------------------------------------- |
| `cwd`       | `process.cwd()` | Root of the repository.                                                                                                                  |
| `packument` | `npmPackument`  | `(name) => Promise<Packument \| undefined>`: a package's versions, `latest` and publish times, for the versions check. `false` skips it. |
| `now`       | `Date.now()`    | When the audit runs, in milliseconds since the epoch, which `minimumReleaseAge` counts back from.                                        |

### `formatReport(report, skill)`

The report as the CLI prints it, with `skill` as the path of the agent audit brief.

### `npmPackument(name)`

Reads a package's packument from npm's registry: its `dist-tags`, `versions` and the `time` each version was published, typed as `Packument` with only what the versions check reads. Resolves to `undefined` when npm has none, and rejects when the registry can't be reached.

### `frameworkPackages`, `tierNames`

The packages the versions check compares with npm, and each tier's name.
