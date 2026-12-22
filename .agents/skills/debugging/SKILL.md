---
name: debugging
description: Debugging (source maps, cache, test failures)
---

# Debugging

## Source maps

Compiled output has source maps. Run with `NODE_OPTIONS=--enable-source-maps` to get TypeScript stack traces. The `mocha-unit-test`, `mocha-integration-test` and `vitest-unit-test` targets already set it.

## Running a single test file

In VS Code, use the play button next to the test ([`vscode-tests`](../../../leyman/vscode-tests/README.md)). From a terminal:

Tests are compiled into `dist-test/` and run against `dist/`, so rebuild both first (`nx run <project>:tsc-test`). Then, from the project directory (mocha is a per-project dev dependency, not on `PATH`):

```bash
NODE_OPTIONS=--enable-source-maps ./node_modules/.bin/mocha './dist-test/unit/my.spec.js' --grep "my test name"
```

Mocha alone runs whatever is on disk, so two things go stale without Nx:

- **Files copied from another project.** A package that reads another's files at test time (shared test vectors, say) reads the injected copy in its `node_modules`, which only the other project's [`sync-injected`](../nx-tasks-reference/SKILL.md#sync-injected) refreshes. After regenerating or editing those files, run `nx run <project>:test` once: Mocha alone would pass or fail against the old copy.
- **Dependencies' builds.** `tsc-test` rebuilds the project and what it depends on; a spec run after editing a dependency without it tests the old `dist/`.

A scratch script follows the tests' rule: import the package by its name, from a file inside the project (see [Importing the code under test](../testing/SKILL.md#importing-the-code-under-test)). A `dist/` path loads a second copy of the module, and values made by one copy fail the other's identity checks with errors that point elsewhere.

## Stale results

```bash
nx run <project>:<target> --skipNxCache   # bypass local and shared (remote) cache
nx reset                                  # clear this worktree's .nx/ cache and daemon
```

Task outputs are also shared between worktrees through the `nx-cache` sidecar. `nx reset` does not clear that. When one shared result is wrong (an input Nx doesn't hash, say), delete that one: see [the worktrees skill](../worktrees/SKILL.md#maintenance-and-troubleshooting). Then fix the target's `inputs`, or it happens again.

## Inspecting targets

Some targets (e.g. `go-build`) are inferred by plugins like `@naxodev/gonx` and never appear in `project.json`, and most come from `targetDefaults` in `nx.json`. Use the resolved config:

```bash
nx show project <project> --json | jq '.targets.<target>'
nx show target inputs <project>:<target>   # what is hashed for caching
```

## Coverage

HTML reports are written to `.coverage/project/<name>/report/index.html`. Only the project's own tests count toward its coverage (see [`coverage-report.sh`](../../../leyman/nx-plugin/scripts/coverage-report.sh)).

## Command not found

`nx`, `biome`, `eslint` (from `leyman/main/node_modules/.bin`) and `scripts/commands` are added to `PATH` by `remoteEnv` in `.devcontainer/devcontainer.json`, so they are only on `PATH` inside the devcontainer. In another worktree, that `PATH` still points at the worktree the container was opened on.
