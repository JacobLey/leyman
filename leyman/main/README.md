# main

Holds the repo's global tools and repo-wide scripts, without exposing them to every package.

It is not published.

## Global tools

Nx, ESLint, Biome, Changesets, TypeScript and the like are dependencies of this package, so they are installed once and aren't available to every other package. The devcontainer puts `leyman/main/node_modules/.bin` on `PATH`, which is why `nx` and the others run without `npx` or `pnpm exec`.

## Lifecycle

[`lifecycle.json`](./lifecycle.json) declares the workspace's task stages and binds work targets to them. `nx run @leyman/main:lifecycle` turns that into the no-op lifecycle targets and their `dependsOn` in every `project.json`. See the [lifecycle skill](./.agents/skills/lifecycle/SKILL.md).

## Scripts

| Script                                                                           | Purpose                                                                                                                                                                                                                                     |
| -------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [`check-fork-manifest.mjs`](./scripts/check-fork-manifest.mjs)                   | Checks that [`fork-manifest.json`](./fork-manifest.json) classifies every pattern file a fork could take, that everything it names exists, and that what it applies hangs together                                                          |
| [`fork-manifest.mjs`](./scripts/fork-manifest.mjs)                               | Copies what the manifest says a fork takes into a directory, and cuts the shared configs down to it                                                                                                                                         |
| [`audit-fork-manifest.mjs`](./scripts/audit-fork-manifest.mjs)                   | Applies the manifest with one real package, installs it from nothing and runs `verify`. Not part of `verify` itself                                                                                                                         |
| [`check-parity.mjs`](./scripts/check-parity.mjs)                                 | Checks that the versions and service settings the devcontainer and CI pin separately still match                                                                                                                                            |
| [`parity.mjs`](./scripts/parity.mjs)                                             | Lists those pins, each with where it is and how to read it, for `check-parity.mjs` and the devcontainer skill's table                                                                                                                       |
| [`populate-versions.mjs`](./scripts/populate-versions.mjs)                       | Writes each version pinned in several files, such as Dagger's, from its one source                                                                                                                                                          |
| [`dagger-source.mjs`](./scripts/dagger-source.mjs)                               | Tells whether a script runs in CI, and inside the source Dagger tests                                                                                                                                                                       |
| [`visible-files.mjs`](./scripts/visible-files.mjs)                               | Lists the files Git would see, from the `.gitignore` files rather than Git, for the checks that read the workspace                                                                                                                          |
| [`workspace-packages.mjs`](./scripts/workspace-packages.mjs)                     | Lists the workspace's packages from `pnpm-workspace.yaml`, among the files Git would see                                                                                                                                                    |
| [`check-workspace-dependencies.mjs`](./scripts/check-workspace-dependencies.mjs) | Checks how packages take their dependencies (`workspace:` and `catalog:`, peers also as devDependencies, none private), the catalogs, and that pending changesets name published packages                                                   |
| [`check-readme-links.mjs`](./scripts/check-readme-links.mjs)                     | Checks that published Markdown links only to absolute URLs or its own headings, and that links to and within the docs site name a page and heading it has                                                                                   |
| [`check-nx-targets.mjs`](./scripts/check-nx-targets.mjs)                         | Checks that `lifecycle.json` binds every target in `nx.json`'s `targetDefaults`, that every target input is a pattern that can match a file, and that every project whose README or `UPGRADING.md` has a `ts` block runs `readme-typecheck` |
| [`nx-rust-plugin.mjs`](./scripts/nx-rust-plugin.mjs)                             | Infers a Rust crate's Nx targets and workspace dependencies from its `Cargo.toml`, because no maintained plugin supports this repo's Nx                                                                                                     |
| [`nx-run-lock.mjs`](./scripts/nx-run-lock.mjs)                                   | An Nx plugin that lets one Nx run at a time work in a worktree, so none builds into the `dist/` another is testing, and starts a dev server without the lock (`release`)                                                                    |
| [`tag-releases.mjs`](./scripts/tag-releases.mjs)                                 | Tags each version npm has at the commit it was published from, whichever run published it. Run by CI's `publish` job                                                                                                                        |
| [`report-scheduled-run.sh`](./scripts/report-scheduled-run.sh)                   | Keeps one issue open for a scheduled workflow while it fails, and closes it once a run passes. Run by the last job of each                                                                                                                  |
| [`audit-starter.mjs`](./scripts/audit-starter.mjs)                               | Runs every `sh` block of the getting-started page in a temporary directory, then `verify`. Not part of `verify` itself                                                                                                                      |
| [`check-go-release.mjs`](./scripts/check-go-release.mjs)                         | Checks a released Go module's `VERSION`, changelog and module path, and that what it requires from the workspace is released                                                                                                                |
| [`link-skills.mjs`](./scripts/link-skills.mjs)                                   | Links the skills this workspace's packages ship into `.agents/skills`, which pnpm only does for installed dependencies                                                                                                                      |
| [`check-skill-references.mjs`](./scripts/check-skill-references.mjs)             | Checks that the skills' frontmatter parses, and that the paths, links and `nx run` targets they name exist                                                                                                                                  |
| [`skill-frontmatter.mjs`](./scripts/skill-frontmatter.mjs)                       | Reads a skill's `name` and `description` the one way the skills table and the checks do                                                                                                                                                     |

## Why the root `package.json` has no dependencies

Nx looks for plugins, executors and generators by package name from `.nx/installation`, then from the workspace root. [`.nx/installation`](../../.nx/installation) is a committed symlink to this package, so what Nx needs (`@naxodev/gonx`, `@nx/js`) is found here, and `nx.json` keeps using plain package names. Nx also runs the `nx` from this package because of it.

That directory is where Nx keeps its own install in a workspace with no root `package.json`. This repo only borrows the lookup: `nx.json` has no `installation` entry, so Nx never installs anything there.

`@nx/js` imports `typescript` without declaring it, so `pnpm-workspace.yaml` adds it as a peer through `packageExtensions`, which resolves to this package's.

Add anything Nx or the repo as a whole needs to this package, not to the root.
