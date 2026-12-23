# Workspace checks

The targets of `leyman/main` that check the workspace as a whole. A new package needs none of them. Part of the [Nx task reference](./SKILL.md).

<!-- fork-manifest:repo-only -->

### `check-fork-manifest`

Fails if a file under one of `leyman/main/fork-manifest.json`'s `roots`, or at the top of the workspace, isn't classified exactly once, or if the manifest names a path, condition or target that doesn't exist (`leyman/main/scripts/check-fork-manifest.mjs`). It then applies the manifest to a temporary directory, with no optional conditions, with each one alone and with all of them, and fails if the result names a script, target, input, patch, catalog entry or config that didn't come along, or a skill in it names a path, link or project (`nx run <project>:<target>`) the fork doesn't have. It also fails if the [fork-manifest skill](../fork-manifest/SKILL.md)'s generated table is out of date. Runs in `check:lint`. It lists files with git and skips inside Dagger, whose source leaves out `.git` and most of the roots, so CI's `test` job runs the script from the checkout before Dagger starts.

**Add when:** Never: only `@leyman/main` has it. A new file under a root goes in the manifest.

### `fork-manifest-audit`

Applies the manifest with `tools/parse-cwd` as a sample package, installs that from nothing, runs `verify` there and checks `lifecycle` generates no drift (`leyman/main/scripts/audit-fork-manifest.mjs`). Defined in `@leyman/main`'s `project.json` and bound to no stage, so `verify` never runs it. It is one target in one project, and it needs the network and a run from nothing, so it is never cached. The weekly `Adoption audits` workflow runs it, and failing there blocks nothing.

**Add when:** Never: only `@leyman/main` has it.

### `starter-audit`

Runs every `sh` block of the [getting-started page](../../../docs/src/framework/getting-started.md) in order in a temporary directory, as a new user would with the published packages, then declares `sync-injected` on the dependency and runs `verify` again (`leyman/main/scripts/audit-starter.mjs`). `--local` installs this repository's builds of those packages instead, for a change before its release. Defined in `@leyman/main`'s `project.json` and bound to no stage, like `fork-manifest-audit`, and for the same reasons never cached. The weekly `Adoption audits` workflow runs it, and failing there blocks nothing.

**Add when:** Never: only `@leyman/main` has it.

### `check-parity`

Fails if a value pinned in more than one place differs between them (`leyman/main/scripts/check-parity.mjs`), naming each location and its value: a Postgres, Valkey or Playwright service setting the devcontainer and Dagger each pin, or a value outside `.devcontainer/Dockerfile` that must agree with a pin in it (the workflows' Node version, Cargo's `rust-version`). Tool versions have one pin, in the Dockerfile, whose `ci` stage is CI's toolchain. The values are listed in `leyman/main/scripts/parity.mjs`, which also generates the parity table in the [devcontainer skill](../devcontainer/SKILL.md#version-parity-devcontainer--dagger). A version with one source is written by [`populate-versions`](./build.md#populate-versions) instead. Runs in `check:lint`. It skips inside Dagger, whose source leaves out `.devcontainer` and `.github`, so CI's `test` job runs the script from the checkout before Dagger starts.

**Add when:** Never: only `@leyman/main` has it. A new pin goes in `parityChecks` in `parity.mjs`; run `nx run @leyman/docs:populate-docs` to update the table.

### `check-skills`

Fails if a skill that a package of this workspace ships (`<package>/skills/<name>/SKILL.md`) isn't linked into `.agents/skills/<name>`, or a link there names a skill no package ships (`leyman/main/scripts/link-skills.mjs --check`). pnpm links an installed dependency's skills once approved, but never a workspace package's, which is where all of this repository's are. Runs in `check:lint`. Fix it with `node leyman/main/scripts/link-skills.mjs`. It skips inside Dagger, whose source leaves out `.agents`, so CI's `test` job runs the script from the checkout before Dagger, as it does `check-parity` and `check-fork-manifest`.

**Add when:** Never: only `@leyman/main` has it.

<!-- fork-manifest:end -->

### `check-skill-references`

Fails if a skill names something that doesn't exist (`leyman/main/scripts/check-skill-references.mjs`). It reads every `SKILL.md` in a `skills/<name>/` directory that Git would commit, each once from its source, with the other `.md` files beside it, and reports:

- frontmatter the skills table can't read (`name` and `description` plain, on one line, between `---` lines ending in a line feed, without `: `, a trailing `:` or ` #`), or a `name` other than the directory's;
- a relative Markdown link, outside code, that doesn't resolve from the file;
- in a repository skill (in an `.agents/skills/<name>/` directory), a path in inline code, read from the root, that doesn't exist or that no committed path matches when it holds a glob or placeholder (`*`, `<pkg>`, `{ts,go}`);
- in a repository skill, `nx run <project>:<target>` with an unknown project or target, or `nx run-many`/`nx affected -t` with a target no project has, code blocks included.

A skill a package ships (`<package>/skills/<name>/`) is read where the package is installed, so only its frontmatter and links are checked, and a link must stay inside the package. It skips what may not mean this repository rather than report a sound reference: code without a `/`, starting with `./` or `../`, whose first directory isn't one at the root (`src/`, `@leyman/configs/...`, `unicorn/no-thenable`), with a URL, or followed by `<!-- not a path -->` (which a skill writes after something shaped like a path that isn't one, such as a Git tag), and paths Git ignores. What Git would commit or ignore is decided by the `.gitignore` files alone, not a user's own excludes. `docs/scripts/populate-docs.mjs` and `fork-manifest.mjs` read the frontmatter with the same `readSkillFrontmatter` (`leyman/main/scripts/skill-frontmatter.mjs`).

Runs in `check:lint`, cached on the skills, the `.gitignore` files, the list of paths Git would commit or has deleted, and the files Nx reads targets from (`project.json`, `package.json`, `pnpm-workspace.yaml`, the local Nx plugins and what the Go and Rust plugins read). The Nx commands need the project graph (`nx graph --file=stdout`), so the installed workspace, and the rest needs a Git checkout, so CI runs them apart: `--no-nx-targets` in the `test` job before Dagger, which still checks that the project of an `nx run` is one a `project.json` names, and `--only-nx-targets` in Dagger's `Test`, which finds the repository skills on disk. Each says what it skipped. Without a root `.agents` directory, as in the source Dagger tests, it checks nothing and says so; with one, outside a Git checkout, it fails.

**Add when:** Never: only `@leyman/main` has it.

<!-- fork-manifest:repo-only -->

### `check-workspace-dependencies`

Fails if a `package.json` or catalog takes a package in this workspace from npm rather than `workspace:` (`leyman/main/scripts/check-workspace-dependencies.mjs`), including through an `npm:` alias. pnpm's `disallowWorkspaceCycles` fails on a cycle, and a published copy is the only way around it. It also fails on a dependency version other than `catalog:` or `workspace:` (peers aside), a published package's peer dependency from a catalog or a bare `workspace:^`, `workspace:~` or `workspace:*` (its range is written out at the lowest version the package works with, `workspace:^<version>` for a workspace package, since those rise with every catalog bump or release), a peer dependency missing from `devDependencies`, a published package that depends on a private one, a named catalog the script doesn't list, a catalog entry nothing uses, `storeDir` in `pnpm-workspace.yaml`, a demo without `"private": true`, and a pending changeset naming a private package or one not in the workspace. Runs in `check:lint`.

**Add when:** Never: only `@leyman/main` has it.

<!-- fork-manifest:end -->

### `check-peers`

Fails on an unmet peer dependency in `pnpm-lock.yaml` (`pnpm peers check --lockfile-only`), including through `peerDependencyRules`. `strictPeerDependencies` only fails an install that resolves: an install that skips resolution, frozen or with a lockfile already up to date, accepts an unmet peer the lockfile records, as in a lockfile merged as text. This check reads the lockfile itself. Declaration warnings (a peer resolved but not declared) don't fail it. Runs in `check:lint`.

pnpm keeps that by design: peer issues come from resolution, and `pnpm peers check` is the check for a tree nobody re-resolved ([pnpm/pnpm#18727](https://github.com/pnpm/pnpm/issues/18727#issuecomment-7462818071)).

### `check-nx-targets`

Fails if a key of `nx.json`'s `targetDefaults` is neither a stage or hook of `lifecycle.json` nor bound by it, a file input of a target or named input (in `nx.json` or a `project.json`) is a pattern under a path Git ignores, which Nx can't see, a target has inputs or is cached but has no `externalDependencies` input (an `nx:noop` needs none), or a project's `README.md` or `UPGRADING.md` has a `ts` block but the project lacks [`readme-typecheck`](./checks.md#readme-typecheck) (`leyman/main/scripts/check-nx-targets.mjs`). It also fails on a binding in `lifecycle.json` for a target `targetDefaults` lacks, and on a parenthesis Nx's globs take literally, such as `*.(c|m)?js`. `{projectRoot}` in `nx.json` is checked against the root `.gitignore`, and only `project.json` files Git would see are read. Runs in `check:lint`.

<!-- fork-manifest:repo-only -->

A file input that matches no file fails too, since a change to what it was written for would rerun nothing. A pattern in `nx.json` has to match in one project at least, and one in a `project.json` in its own. The script lists the few patterns kept for files that may be added, each with the reason. It skips this inside Dagger, whose source leaves files out.

<!-- fork-manifest:end -->

**Add when:** Never: only `@leyman/main` has it.

<!-- fork-manifest:when publishing -->

### `check-readme-links`

Fails if a link would lead nowhere for its reader (`leyman/main/scripts/check-readme-links.mjs`):

- in a published package's Markdown (its README, `WHY-*.md`, `SPEC.md`), a relative link, or an in-page anchor that matches none of the file's headings as GitHub slugs them or an HTML `id` or `name`. npmjs.com renders these files and can't follow either;
- in any Markdown file, a full URL of the docs site that isn't exactly a page's, or whose anchor the page doesn't have;
- on the docs site, a link between pages whose page or anchor doesn't exist. VitePress's build only checks the page.

Files are parsed as GitHub Flavored Markdown, so code isn't read for links, and only files Git would see count, without changelogs. The site's part needs `docs/.vitepress/projects.ts`, for the site's URL, and is left out of a workspace without one. Runs in `check:lint`.

**Add when:** Never: only `@leyman/main` has it.

<!-- fork-manifest:end -->

<!-- fork-manifest:repo-only -->

### `drop-when-check`

Fails on a malformed [`drop-when`](../../../apps/drop-when/) marker (the line beside a workaround naming the upstream fix or the date that ends it) in any file of the workspace that no `.gitignore` ignores, naming the file and line. It leaves out `apps/drop-when`, whose sources, tests and README hold the token as examples. Runs in `check:lint`, cached on every file of the workspace. It reads no Git metadata, so it runs the same in Dagger, whose source has no `.git`.

**Add when:** Never: only `@leyman/main` has it.

### `drop-when-report`

Resolves every marker against GitHub and prints which workarounds are due, as Markdown (`leyman/main/scripts/drop-when-report.sh`): those whose fix is in a release at least 7 days old, matching `minimumReleaseAge`. It takes `GITHUB_TOKEN`, or else `gh auth token`, which only raises the rate limit. Defined in `@leyman/main`'s `project.json` and bound to no stage: it depends on the network and the date, so it is never cached and never part of `verify`. Run it by hand.

**Add when:** Never: only `@leyman/main` has it.

<!-- fork-manifest:end -->
