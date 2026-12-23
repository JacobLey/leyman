---
name: install-package
description: Installing a package dependency
---

# Installing a package

## 1. Add the version to the default `catalog:` in [`pnpm-workspace.yaml`](../../../pnpm-workspace.yaml)

Skip if it is already there. Use the default `catalog:`, so every package gets the same version.

<!-- fork-manifest:repo-only -->

[`check-workspace-dependencies`](../nx-tasks-reference/workspace-checks.md#check-workspace-dependencies) fails on a named catalog it doesn't list with a reason, such as `node-<major>` for a published package's `@types/node` (see [Support floors](../typescript/SKILL.md#support-floors)). When a version really must differ from the default, add the catalog to `namedCatalogs` in [`check-workspace-dependencies.mjs`](../../../leyman/main/scripts/check-workspace-dependencies.mjs) with a comment saying why, and a comment above it in `pnpm-workspace.yaml`.

A package in this repo is never installed from npm, even as a dev dependency, as [`check-workspace-dependencies`](../nx-tasks-reference/workspace-checks.md#check-workspace-dependencies) enforces. If a dependency would make a cycle, which pnpm fails on, change what depends on what instead.

<!-- fork-manifest:end -->

## 2. Reference it from the package's `package.json`

```json
"dependencies": { "some-lib": "catalog:" },
"devDependencies": { "@leyman/expect": "workspace:^" }
```

External packages use `catalog:` and packages in this repo `workspace:^`, and a peer is listed in `devDependencies` too, so it is installed for the package's own build and tests. A published package's peer never takes `catalog:` or a bare `workspace:^`: write out the lowest range the package works with, since its users must install a version in it, and the catalog's rises with every bump. For a package in this repo, `workspace:^<version>` publishes `^<version>`, where `workspace:^` publishes the version current at release.

<!-- fork-manifest:repo-only -->
`check-workspace-dependencies` fails otherwise.
<!-- fork-manifest:end -->

Workspace packages are injected, not symlinked: a dependent sees a copy of only the files the package publishes, and the package's peers resolve from the dependent, as they would from npm. The dependency's `build` keeps the copy current (see [`sync-injected`](../nx-tasks-reference/build.md#sync-injected)).

## 3. Install and build

```bash
pnpm i
nx run-many -t build
```

The build also syncs `tsconfig.json` `references` for new workspace dependencies.
