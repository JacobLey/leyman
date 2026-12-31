---
name: fork-manifest
description: Which infrastructure files a fork of this repo's patterns takes, how to classify a new one, and how the manifest is checked and audited
---

# Fork manifest

[`leyman/main/fork-manifest.json`](../../../leyman/main/fork-manifest.json) draws the line between a pattern a fork takes and what stays in this repo. Classifying is a judgment written by hand. Everything downstream is derived from it.

A fork is the last of the [adoption tiers](https://jacobley.github.io/leyman/framework/adoption) (source: [`docs/src/framework/adoption.md`](../../../docs/src/framework/adoption.md)): the files that can't be packages. The tiers before it are published packages, which the fork installs from npm. Keep that page in step when what a tier installs, buys or costs changes. [Getting started](https://jacobley.github.io/leyman/framework/getting-started) (source: [`docs/src/framework/getting-started.md`](../../../docs/src/framework/getting-started.md)) walks tiers 1 to 3 from an empty directory. `starter-audit` (`leyman/main/scripts/audit-starter.mjs`) runs every `sh` block of it, in order, then declares the `sync-injected` the page asks for in prose and runs `verify` again; the same weekly workflow runs it against npm. Before releasing a change to a published package the page installs, build them and run `node leyman/main/scripts/audit-starter.mjs --local`, which installs this repository's builds through a global pnpmfile. Keep every `sh` block on the page runnable.

## When you hit it

`check-fork-manifest` fails when a new file under one of the manifest's `roots`, or at the top of the workspace, isn't classified. Add one line:

- `entries`: a fork takes it. Add `when` if only some forks need it, and `why` in one line.
- `repoOnly`: it stays here. `why` says what ties it to this repo.

An `nx.json` target, named input or plugin that belongs to one condition goes under `nx` too, so a fork without that condition doesn't get it. Anything else in `nx.json` goes to every fork. Likewise a dependency of a taken `package.json` that only one condition uses goes under `dependencies` (`@changesets/cli` under `publishing`); `apply` then prunes the catalog and patches to what is left. One that only repo-only files use goes in `repoOnlyDependencies` (`drop-when`, which only the repo-only `drop-when-check` target runs). A fork installs every workspace package it doesn't take from npm, so `check-fork-manifest` fails on a dependency on a private one that a fork would keep.

## Lines only some forks take

A file every fork takes can still hold lines only some need: a Dockerfile stage, a compose sidecar, a `pnpm-workspace.yaml` entry. Wrap them in whole-line markers written as a comment of the file's own syntax (`#`, `//` in JSONC, `<!-- -->` in Markdown):

```dockerfile
# fork-manifest:when go
FROM ${GO_IMAGE} AS go
# fork-manifest:end
```

`fork-manifest:when <condition>` keeps the lines only for a fork with that condition, `fork-manifest:repo-only` keeps them for none (this repo's own `permissions`, a rule for one of its packages), and regions nest: a comment naming `dagger/main.go` inside a `go` stage sits in a `dagger` region of its own. A fork never sees the markers, and a blank line left doubled by a cut goes too. `check-fork-manifest` fails on a marker it can't parse, an unknown condition, or an unbalanced region. Prefer a marker to a rewrite in `fork-manifest.mjs`, which only fits what a marker can't express: JSON without comments, or a value a fork renames.

`AGENTS.md` is the one file `apply` writes from what it took: its skills table lists the skills the fork took and those its installed packages ship (which `apply` approves in `pnpm-workspace.yaml`, so pnpm links them), and the signature and manual-section markers go, since nothing in a fork regenerates it. The prose of its manual sections is copied, so keep it true of a fork, with what is only true here in a `repo-only` region. Any other file `docs/scripts/populate-docs.mjs` generates that a fork takes, such as the devcontainer skill and its parity table, loses its signature and markers the same way and becomes the fork's to edit.

## What portable means

A file is portable if it works with the other entries and nothing else. It may mention this repo in a comment, but it can't need a path that a fork doesn't have. If it does, either make it stop needing that (as `lifecycle.json` points its `$schema` into `node_modules`) or put it in `repoOnly` with that as the reason, so the gap stays visible.

## What checks it

| What | When | What it catches |
|------|------|-----------------|
| `check-fork-manifest` | Every `verify` and CI run, a few seconds | Unclassified files, stale paths, conditions and dependencies, malformed region markers, and anything an applied fork names or links to that didn't come along, with no optional conditions, with each one alone and with all of them |
| `fork-manifest-audit` | By hand and weekly, never in `verify` | What only shows up when a fork runs: applies the manifest with `tools/parse-cwd`, installs from nothing, runs `verify` and checks for lifecycle drift, and that `drift` reports nothing right after `apply` |

The audit installs a fork without any optional condition. With each one alone and with all of them, it only checks that `leyman/main` is still formatted, so it doesn't prove the conditional files work: `--with <conditions>` does. Neither reads the prose of the skills, which still name this repo's packages as examples.

A relative Markdown link in a copied file to something the fork doesn't take (a package's source, a skill of an unrequested condition, a page of `docs/`) is rewritten by `apply` to this repository on GitHub, at `main`, following symlinks to the committed source. The link here stays relative. So a copied file may link to anything committed here; `check-fork-manifest` fails only on a link that is broken here too, naming the file and the link. When an example only makes sense in this repo, say so in the prose ("e.g. leyman's `juniper`"), since the link alone won't.

To try a fork by hand, `node leyman/main/scripts/fork-manifest.mjs apply --to <dir> --with go,rust --package tools/parse-cwd` prints what it skipped and why. To audit from CI, run the `Adoption audits` workflow. To audit in Dagger, `dagger api call fork-manifest-audit`.

## Keeping a fork current

`apply` writes `leyman-upstream.json` into the fork: this repository's URL, the commit it copied from, the `with` conditions and extra packages, and each file it copied. From an up-to-date checkout here (with full history, so it has that commit):

- `node leyman/main/scripts/fork-manifest.mjs drift --fork <dir>` lists, for each recorded file, the commits since then that touched it (marking files removed or moved here), and the files added since then under what the fork takes, with the `git diff` command that shows a change.
- `node leyman/main/scripts/fork-manifest.mjs resync --fork <dir>` moves the record to this checkout's commit. It keeps the recorded files the manifest still gives and the fork still has, and adds the new files `drift` listed that the fork now has. A file the fork wrote itself at a manifest path (its own `AGENTS.md`) stays out of the record.

`drift` never compares the fork's files with these: a fork keeps its own values (the Node version, images, names), so only what changed here is news, and its owner decides what fits. Commit here before running `apply`, as the record names `HEAD` and uncommitted changes aren't part of it.

## What a fork gets

Generated from the manifest by `node leyman/main/scripts/fork-manifest.mjs render`. `check-fork-manifest` fails if it drifts.

<!-- fork-manifest:start -->
### Every fork

| Path | Why |
|------|-----|
| `.agents/skills/.gitignore` | pnpm's list of the skill links it makes, which aren't committed |
| `.claude/skills` | links Claude Code's skills directory to .agents/skills, which other agents read |
| `.agents/skills/coding-patterns` | package design, types and DI conventions |
| `.agents/skills/commit-messages` | subject and body conventions |
| `.agents/skills/create-package` | how to add a package |
| `.agents/skills/debugging` | source maps, the cache and test failures |
| `.agents/skills/devcontainer` | runtimes, CLI tools and version parity |
| `.agents/skills/efficient-systems` | budgets, a realistic bench and output-preserving refactors for hot paths |
| `.agents/skills/install-package` | how to add a dependency |
| `.agents/skills/linting-formatting` | ESLint, Biome and auto-fix |
| `.agents/skills/nx-run-tasks` | how to run Nx tasks |
| `.agents/skills/nx-tasks-reference` | what each target does and when to add it |
| `.agents/skills/testing` | Mocha, mocha-chain, Sinon and c8 |
| `.agents/skills/typescript` | SWC, tsconfig and ESM |
| `.agents/skills/updating-dependencies` | how to bump the catalog |
| `.agents/skills/worktrees` | the worktree layout and flow |
| `.agents/skills/writing-readmes` | the README bar |
| `.devcontainer/.dockerignore` | keeps the image's build context empty |
| `.devcontainer/Dockerfile` | the image everything runs in. `apply` cuts the stages of conditions the fork lacks, and names its user after the fork |
| `.devcontainer/devcontainer-lock.json` | pins the devcontainer features |
| `.devcontainer/devcontainer.json` | the container's environment and post-create steps. `apply` cuts what the fork's conditions don't need, and names the container, its service and user after the fork |
| `.devcontainer/docker-compose.yml` | the container and its sidecars. `apply` cuts the sidecars of conditions the fork lacks, names its service after the fork, and gives its Nx cache no upstream |
| `.devcontainer/initialize.sh` | writes the worktree's .env on the host, links the shared Claude settings and plans folder; tolerates a missing local-ingress |
| `.devcontainer/names.sh` | the worktree's DNS labels |
| `.devcontainer/nx-cache-server.mjs` | the Nx cache shared by worktrees, which the compose file always mounts. `apply` drops its default OIDC audience, which names this repo's hosted cache |
| `.devcontainer/tag-pinned-images.sh` | keeps digest-pinned images from looking dangling |
| `.vscode/settings.json` | points the editor at the tools in leyman/main |
| `.vscode/tasks.json` | worktree commands in the editor |
| `leyman/main/.claude/skills` | links Claude Code's skills directory to the package's .agents/skills |
| `leyman/main/.agents/skills/lifecycle` | how the lifecycle stages connect |
| `leyman/main/README.md` | why the global tools live in this package. `apply` cuts its list of scripts to those the fork took, and says the manifest stays here |
| `leyman/main/eslint.config.js` | lints the package's own scripts |
| `leyman/main/lifecycle.json` | declares the stages and binds targets to them |
| `leyman/main/nx-plugin.json` | the options the TypeScript targets in nx.json are written from |
| `leyman/main/package.json` | the global tools |
| `leyman/main/project.json` | the lifecycle targets of the tools package |
| `leyman/main/scripts/check-skill-references.mjs` | the check-skill-references target: skills that name a path, link or Nx target that doesn't exist |
| `leyman/main/scripts/check-nx-targets.mjs` | the check-nx-targets target: unbound target defaults, inputs Git ignores, and targets that name no external packages |
| `patches/nx@24.1.1.patch` | Nx plans each task that reads its dependencies' outputs in a call of its own, sending the whole task graph each time; the patch plans them with the rest, up front, until Nx does |
| `scripts/commands/nx-daemon-bench` | measures the Nx daemon's time and memory |
| `scripts/commands/test-and-fix` | verify with auto-fix |
| `scripts/commands/test-ci` | verify |
| `scripts/commands/test-only` | test |
| `scripts/commands/yolo-claude` | the agent without prompts, in the container |
| `leyman/main/scripts/nx-run-lock.mjs` | the Nx plugin that keeps two runs from building in one worktree at once |
| `leyman/main/test/nx-run-lock.test.mjs` | tests the run lock against the real Nx |
| `leyman/main/test/nx-cache-server.test.mjs` | tests the shared Nx cache's server against stand-ins for the hosted cache and GitHub |
| `leyman/main/test/worktree.test.mjs` | tests scripts/worktree in a real repository, against a stand-in for docker |
| `leyman/main/scripts/visible-files.mjs` | lists the files Git would see from the .gitignore files, for the checks that read the workspace |
| `leyman/main/scripts/skill-frontmatter.mjs` | reads a skill's frontmatter, for check-skill-references and the skills table |
| `scripts/worktree` | creates, opens, lists and stops worktrees and their containers |
| `.gitattributes` | marks generated output |
| `.gitignore` | what the targets write and nothing should commit |
| `.nx/installation` | the link that lets Nx find plugins in leyman/main, so the root package.json stays empty |
| `AGENTS.md` | the agent entry point. `apply` lists in it the skills the fork took and those its installed packages ship |
| `CLAUDE.md` | links to AGENTS.md |
| `biome.json` | formatting rules |
| `nx.json` | target defaults, named inputs and lifecycle targets |
| `package.json` | stays empty by design |
| `pnpm-workspace.yaml` | the catalog and workspace globs. `apply` prunes the catalog and patches to what the fork depends on, and approves the skills of the packages it installs |
| `tsconfig.base.json` | empty on purpose, so Nx hashes it in place of tsconfig.json |
| `tsconfig.json` | the TypeScript project root |
| `leyman/readme-typecheck` | the readme-typecheck target: compiles each package's README examples against its built types |

### `ci`: runs CI on GitHub Actions

| Path | Why |
|------|-----|
| `.github/pull_request_template.md` | the PR checklist |
| `.github/workflows/ci.yml` | the CI workflow |
| `.github/workflows/dagger-generated.yml` | fails on stale Dagger generated code, when a Dagger file changes |
| `.github/workflows/test-uncached.yml` | the weekly CI run with no Nx cache, which catches inputs Nx doesn't hash |
| `leyman/main/scripts/report-scheduled-run.sh` | keeps an issue open while a scheduled workflow fails, run by the last job of each |
| `leyman/main/test/report-scheduled-run.test.mjs` | tests report-scheduled-run.sh against a stand-in for gh |
| `leyman/main/scripts/tag-releases.mjs` | tags the versions npm has, run by the publish job of ci.yml |
| `leyman/main/test/tag-releases.test.mjs` | tests tag-releases.mjs in a real repository, against a stand-in for npm |
| `leyman/main/test/data` | a provenance npm serves, which tag-releases.test.mjs reads |

### `cli`: has packages with a command line interface

| Path | Why |
|------|-----|
| `.agents/skills/cli` | yargs commands collected by a haywire list |

### `dagger`: runs CI through the Dagger module

| Path | Why |
|------|-----|
| `.agents/skills/dagger-ci` | running CI locally and releasing |
| `scripts/commands/dagger-test` | runs CI locally |
| `scripts/nx/dagger-generate.sh` | the dagger-generate target |
| `leyman/main/scripts/populate-versions.mjs` | the populate-versions target, which writes the Dagger version from dagger.toml into the Dockerfile and workflows |
| `leyman/main/scripts/dagger-source.mjs` | tells populate-versions it runs in the source Dagger tests, which has nothing to write |
| `dagger` | the CI module, to copy and adapt |
| `dagger.lock` | the versions dagger.toml's modules resolved to |
| `dagger.toml` | makes the CI module the one `dagger api call` runs, names the SDK that generates its code, and holds the Dagger version |

### `drizzle`: has packages with Drizzle migrations

| Path | Why |
|------|-----|
| `scripts/nx/drizzle-kit-check.sh` | the drizzle-kit-check target |

### `go`: has Go projects

| Path | Why |
|------|-----|
| `scripts/nx/go-coverage-report.sh` | the go-coverage-report target |
| `scripts/nx/gofmt.sh` | the gofmt target |
| `leyman/main/scripts/check-go-release.mjs` | the check-go-release target |
| `scripts/go-release.sh` | CI's check and tagging of released Go modules |
| `.golangci.yml` | the go-lint target's rules |

### `local-ingress`: serves worktrees at https://<worktree>.<repo>.localhost

| Path | Why |
|------|-----|
| `scripts/commands/serve` | runs a project's dev server at the worktree's URL |
| `tools/local-ingress` | the machine's shared HTTPS ingress |

### `publishing`: publishes packages to npm with changesets

| Path | Why |
|------|-----|
| `.agents/skills/versioning` | changesets |
| `leyman/main/scripts/workspace-packages.mjs` | lists the workspace's packages from pnpm-workspace.yaml, for check-readme-links |
| `leyman/main/scripts/check-readme-links.mjs` | the check-readme-links target |
| `.changeset/config.json` | how changesets versions packages |

### `rust`: has Rust crates

| Path | Why |
|------|-----|
| `leyman/main/scripts/nx-rust-plugin.mjs` | infers a crate's Nx targets |
| `scripts/nx/rust-coverage-report.sh` | the rust-coverage-report target |
| `scripts/nx/rustfmt.sh` | the rustfmt target |
| `Cargo.toml` | the workspace's crates |
| `Cargo.lock` | the crates' resolved versions |

### `tofu`: has OpenTofu projects

| Path | Why |
|------|-----|
| `scripts/nx/tofu-fmt.sh` | the tofu-fmt target |
| `scripts/nx/tofu-validate.sh` | the tofu-validate target |

### `vscode-tests`: wants the editor's test explorer

| Path | Why |
|------|-----|
| `.vscode/extensions/leyman-tests` | loads the test explorer from leyman/vscode-tests |
| `leyman/vscode-tests` | vendor: what the test explorer extension loads |

### Stays in this repo

| Path | Why |
|------|-----|
| `.agents/skills/framework-audit` | a link to @leyman/framework's source; a fork has pnpm link its installed copy (approved in pnpm-workspace.yaml by `apply`, as by nx-plugin init) |
| `.agents/skills/eslint-config` | a link to @leyman/eslint-config's source; a fork has pnpm link its installed copy (approved in pnpm-workspace.yaml by `apply`, as by nx-plugin init) |
| `.agents/skills/principles` | a link to @leyman/configs' source; a fork has pnpm link its installed copy (approved in pnpm-workspace.yaml by `apply`, as by nx-plugin init) |
| `.agents/skills/lamassu` | a link to lamassu's source; a fork that installs lamassu has pnpm link its installed copy once it approves it in pnpm-workspace.yaml |
| `.agents/skills/mocha-chain` | a link to mocha-chain's source; a fork has pnpm link its installed copy (approved in pnpm-workspace.yaml by `apply`, as by nx-plugin init) |
| `.agents/skills/nx-lifecycle` | a link to nx-lifecycle's source; a fork has pnpm link its installed copy (approved in pnpm-workspace.yaml by `apply`, as by nx-plugin init) |
| `.agents/skills/fork-manifest` | how this repo's classification works; a fork keeps the list of what it took |
| `.agents/skills/projects` | this repo's table of packages; a fork writes its own |
| `.agents/skills/docs-site` | written by, and about, the scripts and pages in this repo's `docs`; a fork with a docs site writes its own |
| `.github/ISSUE_TEMPLATE` | names this repo's packages and links |
| `.github/workflows/comparison-report.yml` | reports on genever against other tools, for this repo's docs site |
| `.github/workflows/adoption-audits.yml` | audits this repo's classification and getting-started page |
| `CODE_OF_CONDUCT.md` | a fork writes its own |
| `CONTRIBUTING.md` | a fork writes its own |
| `DEPRECATED_PACKAGES.md` | this repo's published history |
| `LICENSE` | a fork chooses its own |
| `README.md` | a fork writes its own |
| `SECURITY.md` | a fork writes its own |
| `docs` | this repo's docs site content |
| `e2e` | tests of this repo's published packages |
| `infra` | this repo's hosted cache deployment |
| `leyman/main/fork-manifest.json` | this repo's classification; a fork keeps the list of what it took |
| `leyman/main/scripts/audit-fork-manifest.mjs` | proves this repo's classification by running it |
| `leyman/main/scripts/audit-starter.mjs` | runs this repo's getting-started page |
| `leyman/main/scripts/check-fork-manifest.mjs` | checks this repo's classification |
| `leyman/main/scripts/check-parity.mjs` | anchored on this repo's Dockerfile, compose file and Dagger module |
| `leyman/main/scripts/parity.mjs` | the pins check-parity compares, anchored on this repo's Dockerfile, compose file and Dagger module |
| `leyman/main/scripts/check-workspace-dependencies.mjs` | holds this repo's named catalogs and demos layout, and only matters to a workspace that also publishes what it depends on |
| `leyman/main/scripts/drop-when-report.sh` | runs drop-when, a private package of this repo, until it is published |
| `leyman/main/scripts/fork-manifest.mjs` | applies this repo's classification; a fork keeps the list of what it took |
| `pnpm-lock.yaml` | a fork resolves its own after pruning the catalog |
| `apps/check-package` | on npm as @leyman/check-package: a fork installs it |
| `leyman/configs` | on npm as @leyman/configs: a fork installs it |
| `leyman/eslint-config` | on npm as @leyman/eslint-config: a fork installs it |
| `leyman/expect` | on npm as @leyman/expect: a fork installs it |
| `leyman/framework` | on npm as @leyman/framework: a fork runs it |
| `leyman/nx-plugin` | on npm as @leyman/nx-plugin: a fork installs it |
| `leyman/mutation` | on-demand mutation testing, proven on three of this repo's packages; private, so a fork would vendor it |
| `leyman/main/scripts/link-skills.mjs` | links this workspace's packages' skills to their source; a fork installs the packages, and pnpm links their skills |

<!-- fork-manifest:end -->
