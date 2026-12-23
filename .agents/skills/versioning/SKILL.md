---
name: versioning
description: Versioning packages with changesets
---

# Versioning and Changesets

> Config: [`../../../.changeset/config.json`](../../../.changeset/config.json)

Every change to a published package's behavior, API or runtime dependencies needs a changeset. `changeset` is interactive, so as an agent write the file directly as `.changeset/<adjective-noun-verb>.md`<!-- not a path -->:

```md
---
"package-name": patch
---

Description of the change, written for the package's CHANGELOG.
```

Use the npm package name (from `package.json`), not the directory name. One file can list several packages.

A breaking change also gets an entry in the package's [`UPGRADING.md`](../writing-readmes/SKILL.md#upgrade-notes), under the coming major version: what changed, who notices, and the way back.

A changeset for a package on the [docs site](../docs-site/SKILL.md#documented-packages) usually means its pages need updating too.

## No changeset needed for

- Private packages (`"private": true`), such as `@leyman/main`
- Changes only to tests, dev tooling, configs, CI or devDependencies

## Releasing

Don't run `changeset version` or publish by hand. After a changeset merges to `main`, CI opens a "Version Packages" PR; merging that PR publishes to npm. See the [dagger-ci skill](../dagger-ci/SKILL.md#releasing). The exception is `changeset version` on a branch [patching an older major](../dagger-ci/SKILL.md#patching-an-older-major).

<!-- fork-manifest:when go -->

## Go modules

Changesets only versions npm packages. A released Go module ([apps/genever/go](../../../apps/genever/go/), [apps/populate-files/go](../../../apps/populate-files/go/), [tools/aws-emulator-launch/go](../../../tools/aws-emulator-launch/go/), [tools/generated-signature/go](../../../tools/generated-signature/go/), [tools/idempotency-keys/go](../../../tools/idempotency-keys/go/)) has a `VERSION` file (`X.Y.Z`) and a `CHANGELOG.md`, both edited by hand: to release, bump `VERSION`, add a `## X.Y.Z` section at the top of the changelog, and merge to `main`; CI tags `<directory>/vX.Y.Z` ([dagger-ci](../dagger-ci/SKILL.md#releasing)). A pull request that changes a released module's code without bumping its `VERSION` fails. A tag can't be changed once the Go proxy has it, so a mistake is fixed with a new version, whose `go.mod` can [`retract`](https://go.dev/ref/mod#go-mod-file-retract) the bad one. The proxy also caches `@latest` for a while, so a new version can take some minutes to be what `go get <module>@latest` picks.

A released module requires its workspace dependencies at their `VERSION` (with a `replace` to the workspace copy, which consumers ignore), and `check-go-release` fails otherwise. So when a module needs a dependency's unreleased change, bump the dependency's `VERSION` too, and require the new version. It doesn't need a changeset; a change to the TypeScript package it ports still does.

`go install <module>/cmd/...@<version>` refuses a module whose `go.mod` has `replace` directives, so the genever command is installed with `go get -tool` (which ignores a dependency's `replace`) instead. A root `go.work` doesn't avoid them: Go still fetches each workspace module's required version, which doesn't exist until it is tagged.

<!-- fork-manifest:end -->

<!-- fork-manifest:repo-only -->

[`check-workspace-dependencies`](../nx-tasks-reference/workspace-checks.md#check-workspace-dependencies) fails on a changeset naming a private package, or one no longer in the workspace (which would make `changeset version` fail), so edit or delete changesets when removing a package.

<!-- fork-manifest:end -->
