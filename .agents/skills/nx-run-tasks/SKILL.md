---
name: nx-run-tasks
description: Running Nx tasks (build, test, check, etc.)
---

# Running Nx Tasks

```bash
nx run <project>:<target>
nx run-many -t <target> [-p <project1> <project2>]
nx affected -t <target>        # vs main
```

Run the high-level target you care about (`build`, `test`, `check`, `verify`). Its dependencies run first and are usually cache hits. See the [lifecycle skill](../../../leyman/main/.agents/skills/lifecycle/SKILL.md) for the ordering.

## Scoping a run

A run's fixed cost comes from the size of its task graph, not from how much changed. With everything cached, on 14 cores:

| Run | Tasks | Takes |
|-----|-------|-------|
| `nx run-many -t verify` | about 3,100, of which 660 are cacheable | about 32s |
| `nx run <project>:verify` | 400 for a package with many dependencies | 3–6s |

Most of the 32s is Nx's own main thread, which stays fully busy: hashing one at a time the 530 tasks that read their dependencies' build output (about 22ms each, in native code), and replaying each cached task's output. A patch (`patches/nx@24.1.1.patch`) has Nx plan those tasks with the rest, up front, where each used to be planned in a call of its own, which took another 8s. More cores don't shorten it, and a one-line change still pays it.

So match the run to the edit:

1. **One file:** lint the file and run its spec directly, 2–3s each (see [linting-formatting](../linting-formatting/SKILL.md#one-file) and [debugging](../debugging/SKILL.md#running-a-single-test-file)).
2. **One package:** `nx run <project>:test` while iterating, then `nx run <project>:verify` before committing. Only what the edit invalidates reruns.
3. **Everything:** `test-ci` after a run of commits, and before a rebase, merge or sync. A change to a package others depend on reruns their tests here and only here, so this is the run that finds what a project's own `verify` can't.

Run `nx` from the workspace root. From a package folder, any task with a sync check fails with "The workspace is out of sync" and a list of stale TypeScript references, though nothing is: with the daemon off, as it is here, `@nx/js` looks up each tsconfig's `extends` from the working directory ([nx#38421](https://github.com/nrwl/nx/issues/38421)). Don't reach for `--skip-sync`, or for `nx sync`, which from there removes the references; change directory.

<!-- @drop-when released https://github.com/nrwl/nx/issues/38421 -->

One Nx run at a time works in a worktree: a build deletes and rewrites `dist/`, so a second run's tests could load a half-written one, and Nx would cache it. A run waits for the one in progress and says which it is ([`nx-run-lock.mjs`](../../../leyman/main/scripts/nx-run-lock.mjs), an Nx plugin). What to know about it:

- A run that waited fails if a file changed meanwhile, since Nx had already hashed it. Run it again.
- It gives up after nearly 10 minutes, and names the run that is still going.
- A dev server's target starts it with `exec node <path>/nx-run-lock.mjs release <command>`, or no other run could start while it is up.
- It needs Linux, and the Nx daemon off, as in the devcontainer. Anywhere else a run says that it has no lock and goes on, so don't start a second one.

`test` only tests the project itself. To test everything, use `nx run-many -t test` or `nx affected -t test`.

`--excludeTaskDependencies` rarely does what you want. Tests run from `dist/`, so skipping the build means testing stale code. It also misses the cache, and fills it with entries nothing reuses: without the dependencies in the graph, every target hashing their outputs (`dependentTasksOutputFiles`) gets a different hash.

Nx finds plugins like `@naxodev/gonx` through `.nx/installation`, a link to `leyman/main`, which is how they load with nothing in the root `package.json`.

## Configurations

- `-c fix`: auto-fix lint (`eslint`). Formatting (`biome`) always writes outside CI; `-c check` makes it check only.

## Shortcuts (`scripts/commands`, on `PATH`)

| Command | Runs |
|---------|------|
| `test-only` | `test` with `--nxBail`: build + test, no lint. Fastest feedback |
| `test-and-fix` | `verify` with `-c fix` |
| `test-ci` | `verify` (lint + test, including `coverage-report`): what CI runs |
| `serve [project]` | `dev` with plain output (no task view), at `https://<worktree>.<repo>.localhost`. Without a project, the only one with a `dev` target |
| `dagger-test` | The full CI pipeline in a container (see [dagger-ci](../dagger-ci/SKILL.md)) |

## Finding targets

`nx show project <project>` lists the resolved targets, including ones inferred by plugins (e.g. `go-build`). Work targets are described in [nx-tasks-reference](../nx-tasks-reference/SKILL.md).
