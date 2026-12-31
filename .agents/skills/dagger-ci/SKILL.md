---
name: dagger-ci
description: Running CI locally with Dagger, how releases to npm work, and patching an older major version of a package (e.g. a security fix for v1 after v2 shipped)
---

# Dagger CI

> Dagger docs: [dagger.io](https://dagger.io/) · [Go SDK](https://docs.dagger.io/reference/sdks/go/)
> CI config: [`../../../dagger/`](../../../dagger/) · GitHub Actions: [`.github/workflows/ci.yml`](../../../.github/workflows/ci.yml)

GitHub Actions only calls Dagger, so the same pipeline runs locally in a clean container. That catches anything that only works because of local state (untracked files, stale `dist/`, a dependency missing from the lockfile).

Nx decides what to build and test; Dagger only provides the environment. Keep pipeline logic in Nx targets, not in Go. The exception is what a release decides (which packages to publish, in what order and under which dist-tag, what each publish reports, and a version PR's notes): that is Go, in [`dagger/release`](../../../dagger/release/), a module that knows nothing of Dagger and is tested to 100% coverage, while `main.go` keeps only what needs the engine. Change release behavior there, with a test. Which commit each version is tagged at needs Git, which the source Dagger works on leaves out, so that is [`tag-releases.mjs`](../../../leyman/main/scripts/tag-releases.mjs), which the workflow runs from the checkout, with tests of its own.

## Pipeline (`dagger/main.go`)

1. The toolchain: the `ci` stage of [`.devcontainer/Dockerfile`](../../../.devcontainer/Dockerfile), built with `DockerBuild`, which takes every tool from the same stages as the devcontainer (Node and pnpm, Go and `golangci-lint`, Rust with `cargo-llvm-cov` and `wasm-bindgen`, OpenTofu, AWS Emulator, and the Postgres client tools), so each version is pinned once (see the [devcontainer skill](../devcontainer/SKILL.md#dockerfile-layout)). `base` adds the pipeline's own settings: `CI`, Cargo and Go offline, the caches and the workdir
2. `cargo fetch --locked`, `go mod download` and `pnpm fetch` from the lockfiles alone, then copy the source (filtered by `.gitignore`) and `pnpm install --offline`, carrying over the store and the metadata cache (the install checks the lockfile against the supply-chain policies). Source-only changes reuse the cached fetch.
3. `nx run-many -t build --exclude @leyman/docs`, with Postgres bound already (`DATABASE_URL`): `prepare`, which the build runs, snapshots schemas from migrations (`schema-snapshot`). The docs site reads every other build and takes minutes, so building it here would leave the rest waiting: `Test`'s `verify` builds it beside the tests, and `Docs` for the deploy
4. `Test`, what every change is held to: `test-ci`, with the services some tests run against (Valkey, Playwright, and Postgres), bound under the same hostnames and with the same settings as the devcontainer's sidecars. Beside it, from the same build, `docs/scripts/populate-docs.mjs` with the files it generates in paths the source leaves out (the root `README.md` and `AGENTS.md`, the projects and docs-site skills and the issue templates) added back from the `generated` argument, which holds only those and the skills `AGENTS.md` lists, so it fails when one is out of date, then the Nx commands the skills name (`check-skill-references.mjs --only-nx-targets`).
5. `Floors`, the checks that a release is safe, none of them cached. From the same build, the targets of [`e2e/published-entrypoints`](../../../e2e/published-entrypoints) one after the other, with the same services: `floor-test` imports each published package on its floor, the exact oldest Node.js its `engines` allows (`nodeFloorImages`, one image per floor, only their binaries, under `NODE_FLOORS`; a floor without an image fails); `floor-types` checks each one's declarations and type tests on the TypeScript floor, 6.0 (see [Support floors](../typescript/SKILL.md#support-floors)); `floor-suites` runs each one's own test suites on its Node.js floor, without coverage; `lowest-suites` runs them again with the lowest version of each third-party dependency and peer its ranges allow, installed from the registry. They run in turn because `floor-types` runs a `tsc` per CPU for minutes, which slows tests beside it past their timeouts. Beside them, `goFloorTest` runs the tests of each released Go module (one with a `VERSION`) with the Go minor its `go` directive names, at that minor's newest patch (`goFloorImages`, one image per floor, only their toolchains, under `GO_FLOORS`; a module whose floor has no image fails), with Valkey and Postgres bound.

CI runs them as two jobs with different roles ([`ci.yml`](../../../.github/workflows/ci.yml)):

| Job      | Runs on                                                                             | Gates                                     |
| -------- | ----------------------------------------------------------------------------------- | ----------------------------------------- |
| `test`   | every pull request, push and nightly run                                            | every other job                           |
| `floors` | after `test` passes, on pushes to `main` and `release/*` and nightly, never on a PR | `version` and `publish`, and nothing else |

`test` is the bar for a change, so it stays fast. `floors` is the bar for a release: slower, and only a release needs it. It runs one at a time per branch, and only the newest commit waits for it, so a run covers everything that landed during the one before (the commits it skipped show `floors`, `version` and `publish` as canceled; the newer commit's run does them). While it fails, the "Version Packages" PR stops updating and nothing is published, until a later commit passes. `docs` and `nx-cache` don't wait for it. The nightly run repeats both, which catches a floor broken from outside the repository (a new release of a dependency or peer within a range).

Since a pull request doesn't run `floors`, run it locally (`dagger api call floors`, or `dagger-test` for both) before pushing a change to what it checks: an `engines` range, a dependency or peer range of a published package, a test runner or its configuration, or code that picks an API by runtime version.

**If Dagger passes, CI passes.**

## Running Locally

```bash
# Full CI simulation (same pipeline as GitHub Actions)
dagger-test

# Regenerate the code the module compiles against, after changing `dagger/main.go`'s functions (`prepare` runs it too)
dagger generate --auto-apply

# CI's environment before any source is added (the Dockerfile's `ci` stage and the pipeline's settings), to look around
dagger api call toolchain terminal
dagger api call toolchain with-exec --args=node,--version stdout
```

Run `test-ci` first; it is much faster. Use Dagger to confirm before pushing. Dagger needs Docker (available in the devcontainer via docker-outside-of-docker). The first run is slow while layers are cached.

## Reading a failed run

A failed job's log is tens of thousands of lines (Dagger prints every step of every task, and its color codes as text), and the failure is rarely near the end. Save it once, strip it, and search it, rather than reading it:

```bash
gh run list --workflow ci.yml --status failure --limit 5
gh run view <run id> --log-failed \
    | sed -E 's/\^\[\[[0-9;]*m//g; s/\x1b\[[0-9;]*m//g; s/^[^\t]*\t[^\t]*\t[^ ]* //' > /tmp/ci.log

grep -n -A6 'Failed tasks:' /tmp/ci.log              # which Nx tasks failed
grep -n '> nx run <project>:<target>' /tmp/ci.log    # where one's output starts
grep -n -A12 '[0-9] failing\|--- FAIL\|test result: FAILED' /tmp/ci.log   # Mocha, Go and Rust failures
```

Then reproduce with that task alone (`nx run <project>:<target> --skipNxCache`). CI gives each Mocha test 30 seconds, so one that fails there with `Timeout of 30000ms exceeded` hangs, rather than being slow on a loaded runner: see [the timeouts in the testing skill](../testing/SKILL.md#layout). When no task failed, the step that did is the last `ERROR` line Dagger printed (`grep -n ' ERROR ' /tmp/ci.log`).

## Caching

- **Whole function calls are cached** (Dagger ≥0.19), keyed on the module's code, the arguments and the source directory's contents. Re-running `dagger-test --uncached` with nothing changed prints only `Ci.test CACHED`, then `Ci.floors CACHED`, each in about a second; that means the same inputs already passed, not that nothing was checked. A plain `dagger-test` never gets this, because its cache service argument differs between runs: with nothing changed it runs the function again, with Nx replaying results (about 40 seconds). Failures are not cached. `Publish` is marked `+cache="never"` because its result depends on the npm registry.
- **Locally**, the Dagger engine persists, so unchanged steps (like `pnpm install`) are cached. `dagger-test` also keeps Nx results in the `dagger-nx-cache` sidecar, shared between worktrees, so only tasks whose inputs changed run, as in CI. It holds only what Dagger built here, and never reads the devcontainer's Nx cache, whose results come from a different environment, or the hosted cache. So a test can pass by replaying an earlier result: run `dagger-test --uncached` to run every task, for a suspected missing Nx input or a last check before a release. A failed task is never cached. A container from before this sidecar existed needs a rebuild, and until then `dagger-test` says so.
- **In GitHub Actions**, the engine starts cold every run. Nx results come from the hosted cache ([`infra/nx-cache`](../../../infra/nx-cache/README.md)), through [`nx-cache-server.mjs`](../../../.devcontainer/nx-cache-server.mjs) running on the runner and passed to Dagger as a host service (`test --nx-cache=tcp://localhost:3000`, and the same for `floors`). Its local directory starts empty every run: nothing is kept on GitHub's side. Every run reads from the hosted cache (once the `NX_CACHE_UPSTREAM` variable is set), and pushes to `main` write to it, with the job's GitHub OIDC token, so PRs read main's results, never the reverse. Each cached result expires 7 days after it was stored (`NX_CACHE_MAX_AGE_DAYS`, never served after that); emptying the bucket discards everything at once. Those runs also upload a result they read again once it is `NX_CACHE_REFRESH_AFTER_DAYS` old, so results in use never expire. `test` and `floors` also run nightly on `main` (`schedule` in `ci.yml`), writing like a push, so the cache stays warm through a quiet week. Weekly, `test-uncached.yml` runs `test` and `floors` with no Nx cache at all, on separate runners, so a cache input Nx doesn't hash shows up as a failure there; it is its own workflow so it never shows on a PR. Dagger still only sees `tcp://localhost:3000`. The `docs` job reads the hosted cache too, never writing to it, so it reuses what `test` built for the same commit. `comparison-report.yml` is a separate nightly workflow, never on a PR or push, which reports on genever, genever-go, xenever, lease-cache, juniper and lamassu against other tools ([`e2e/genever-comparison`](../../../e2e/genever-comparison), [`e2e/genever-go-comparison`](../../../e2e/genever-go-comparison), [`e2e/xenever-comparison`](../../../e2e/xenever-comparison), [`e2e/lease-cache-comparison`](../../../e2e/lease-cache-comparison) on a Valkey service, [`e2e/juniper-comparison`](../../../e2e/juniper-comparison), [`e2e/lamassu-comparison`](../../../e2e/lamassu-comparison) on Postgres and OpenFGA and Cerbos services that only this run starts): it holds no secrets, reads the hosted cache, and a second job commits the reports (`genever.json`, `genever-go.json`, `xenever.json`, `lease-cache.json`, `juniper.json`, `lamassu.json`) to `refs/reports/comparison`, which the docs site's comparison pages fetch. `deploy-nx-cache` deploys the hosted cache's Worker, from the `nx-cache` job on `main`, with no cache: its build takes seconds.
- **Checking the cache server in CI:** its output goes to a file, printed by the `Show Nx cache server log` step at the end of the `test` job (a background process's output is lost once its step ends). Look there for `Refreshed <hash> upstream` and `... failed` lines. Refreshes start only once results are `NX_CACHE_REFRESH_AFTER_DAYS` old, so a run with none isn't a fault by itself.

### Speed-ups measured and dropped

Measured during the 2026-11-01 CI audit (60 runs; `test` on a `main` push had a median of about 12 min). Reopen one only with new numbers:

- **A prebuilt toolchain image on GHCR:** setup takes about 70–80 s since the prebuilt Rust CLIs, and the image cost 36 s to fetch plus a 535 MB download. Revisit only if setup grows well past that; the image would be the Dockerfile's `ci` stage, pushed as is.
- **`actions/cache`** (dropped 2026-11-06): the hosted cache already holds `main`'s results, so all a PR lost is reuse of its own previous push.
- **Streaming an upstream hit to Nx while it downloads:** once headers are sent, a failed upstream body can't become a miss, and Nx's `HttpRemoteCache` then aborts the whole run (`Failed to read remote cache response body`). Downloading first keeps an upstream blip a miss. Worth revisiting only if the hosted cache supports `Range`.
- **Fewer connections to the cache server:** `connection: close` costs about 1.8k TCP connections per run through the Dagger tunnel; the comment in `nx-cache-server.mjs` says why it stays.
- **`NX_PARALLEL`:** in CI, 6 on 4 vCPU was 14% faster but starved cold runs' tests into timeouts, so it's 4; check a cold run's `test` job (16–20 min) before changing it. In the devcontainer, 10 instead of 5 saved 20 s uncached and nothing warm, so it stays 5 to leave room for other worktrees.
- **Sharding `verify` across jobs:** more workers for less than proportional time, so more compute overall, and a more complicated workflow.
- **`nx affected` on PRs:** it saves only hashing and no-op scheduling (about 1 min on a cached run), and needs base-ref plumbing inside Dagger. The remote cache already dedupes.
- **Inferring the empty orchestration targets** instead of declaring them in `project.json`: the plugin would need a published `nx-lifecycle` loaded on every command, and the repo would stop testing its local build.
- **Small costs:** caching formatters (about 3.4 s of CPU, and a target that writes locally but checks in CI is a muddy thing to cache), runtime inputs (2–76 ms each), `sync-injected` (about 0.7 s), lifecycle no-op tasks (about 1 s in a warm `verify`). ARM runners: every pinned tool has an arm64 checksum, but nothing shows they'd be faster.

## Scheduled runs

Nobody watches a scheduled run, so each scheduled workflow ends in a `report-failure` job, which needs the jobs the run is judged by and runs [`report-scheduled-run.sh`](../../../leyman/main/scripts/report-scheduled-run.sh). It opens an issue when a run on `main` fails, comments on it for each one that fails after, and closes it once one passes, so a workflow never has more than one open. The issue is found by its title, so give each workflow its own (`TITLE`). A run of `main` started by hand closes the issue when it passes, so a fix needn't wait for the next scheduled run, but doesn't report a failure. A canceled run reports nothing, nor does a push or a pull request. A new scheduled workflow copies the job, which alone has `issues: write`: from `ci.yml` if it also runs on a push or a pull request, since the job's `if` is what keeps those from closing the issue.

<!-- fork-manifest:repo-only -->

## Adoption audits

The weekly `Adoption audits` workflow (`adoption-audits.yml`) runs two Dagger functions, each on every call since they resolve from the registry. A failure there blocks nothing, and opens an issue ([scheduled runs](#scheduled-runs)).

- **`fork-manifest-audit`**: runs the [fork manifest](../fork-manifest/SKILL.md)'s audit from a source that keeps the files `New` leaves out, without `.git`.
- **`starter-audit`**: runs the getting-started page's commands (`leyman/main/scripts/audit-starter.mjs`) in a container holding only the page and the script, so everything else comes from npm.

<!-- fork-manifest:end -->

## Releasing

Every push to `main` runs, after `test` passes (`version` and `publish` also wait for `floors`). What `version-notes` and `publish` decide below is made in `dagger/release`, tested against a fake registry; `main.go` reads the files and runs `pnpm` and `npm` for it.

- **`version`**: `dagger api call version` applies pending changesets (bumps versions, writes changelogs), and the workflow opens or updates a "Version Packages" PR from the result. `dagger api call version-notes` writes the PR body: each public package's version bump and its new changelog section. It needs full git history, which Dagger loads from the checkout as a `GitRepository`, so changelogs can cite the commit that added each changeset.
- **`publish`**: `dagger api call publish` builds from scratch (no Nx cache, and not the docs site), finds every public package whose version is not on npm, `pnpm pack`s it (resolving `workspace:`/`catalog:`), and publishes the tarball with `npm` using trusted publishing (OIDC) with provenance. A package not yet on npm can't be published this way (`ENEEDAUTH`): its name is set up by hand first, see [create-package](../create-package/SKILL.md#then). A version below the package's `latest` goes under a `release-<major>` dist-tag ([patching an older major](#patching-an-older-major)). It publishes one package at a time, each after the packages it depends on (all but `devDependencies`), and stops at the first that npm rejects, so nothing is published while a dependency it needs isn't. It prints `on npm <name>@<version>` for each version npm has already (but the `0.0.0` a new name is set up with), `published <name>@<version>` for each package it publishes, and `failed <name>@<version>: <error>` for the one that failed (a failure is in the output, not the exit code). npm's version documents lag a publish by minutes, so a push soon after a release can find a version missing that the run before it published; npm then refuses to publish over it, and that package prints `already published <name>@<version>` instead, and doesn't stop the packages after it. With nothing new to publish it only prints what is on npm, so merging a version PR is what triggers a release.
- **Tags**: `Tag releases` runs [`tag-releases.mjs`](../../../leyman/main/scripts/tag-releases.mjs) on that output, which pushes a `name@version` tag at the run's commit for each one published (with the `RELEASE_TAG_TOKEN` fine-grained PAT in the `npm` environment, since `GITHUB_TOKEN` can't push a tag whose commit's workflows differ from main's), then fails if one didn't. A version that was on npm already and has no tag was published by a run that stopped before tagging it: the next run, or a rerun, tags it at the commit its [provenance](https://docs.npmjs.com/viewing-package-provenance) on npm names, not at its own. It fails, naming the package, when npm has no provenance for the version, or it names another repository or workflow, or a commit outside the branch's history: tag that one by hand (`git push origin <commit>:refs/tags/<name>@<version>`), or rerun the job if it was published minutes before, as npm may not serve the provenance yet. Each branch only tags its own: `main` leaves what a `release/*` branch published, and a release branch what it carries from `main`.
- **GitHub release**: a run that tagged anything then creates one (`Create GitHub release`), tagged `published-<date>-<commit>` (and the attempt, for a rerun), listing each package it tagged, a late one included, and its changelog section, rather than a release per package, which would notify watchers once per package of the same merge. Only `main`'s releases are marked latest.
<!-- fork-manifest:when go -->
- **Go modules**: changesets doesn't do Go, and a Go module is released by a git tag, `<directory>/v<version>` (e.g. `apps/genever/go/v0.1.0`<!-- not a path -->), which the Go proxy caches for good. A released module has a `VERSION` file and a `CHANGELOG.md`, bumped by hand in a commit (see the [versioning skill](../versioning/SKILL.md#go-modules)). [`scripts/go-release.sh`](../../../scripts/go-release.sh) does both halves. In `test`, `go-release.sh check origin` fails a pull request that changes what consumers build of a released module (anything but its tests, Markdown, `LICENSE` and `project.json`, since `go:embed` can read any file) since its tag without bumping its `VERSION`, since consumers would get the tagged code while CI tested other code, and a module with a `VERSION` but no `check-go-release` target. After `dagger api call publish` (and even when it failed), the `publish` job's `Tag Go modules` step runs `go-release.sh tag`: the same checks, then every module whose tag doesn't exist yet is tagged in one atomic push with `RELEASE_TAG_TOKEN`, printing `tagged <tag>` for each. So merging a `VERSION` bump to `main` is what releases a module. `check-go-release` (in `test`) has already made sure each requires its workspace dependencies at their `VERSION`s, so a dependency bumped in the same commit is tagged in the same push.
<!-- fork-manifest:end -->
- **`docs`**: `dagger api call docs --nx-cache=tcp://localhost:3000 export --path ./site` builds the [docs site](../../../docs/README.md), and the workflow deploys it to GitHub Pages (`actions/deploy-pages`, authenticated with OIDC). Requires Pages to be set to deploy from GitHub Actions in the repo settings.

Rehearse locally:

```bash
# What would be published, validated with `npm publish --dry-run`
dagger api call publish --dry-run

# The docs site that would be deployed (add --nx-cache=tcp://dagger-nx-cache:3000 after `docs` to reuse dagger-test's results)
dagger api call docs export --path ./site

# What a version PR would change. A worktree's `.git` points outside it, so pass a normal clone
# (or a remote URL such as https://github.com/JacobLey/leyman); it versions that repo's HEAD.
dagger api call version --repo=<clone> as-patch contents

# The body of that version PR
dagger api call version-notes --repo=<clone>
```

## Patching an older major

Old majors are not maintained on an ongoing basis. Each `name@version` tag is a full snapshot (source, lockfile, Dagger module, devcontainer), so a branch is only created when a fix is needed. See [`SECURITY.md`](../../../SECURITY.md) for what is promised.

First check who it would help (npm's per-version downloads). If almost nobody is on that major, `npm deprecate` and an advisory may be enough. Otherwise:

1. If the latest major is affected, fix it on `main` first, with a regression test.
2. Pick where to cut `release/<package>-<major>.x` from, in a new worktree:
   - **The newest tag of that major**, if `pnpm install --frozen-lockfile` still works there and it has a `ci.yml` that publishes. An older tag would reuse version numbers already on npm, and `publish` silently skips those.
   - **`origin/main` otherwise**, as for `punycode-esm@1.0.16`. Put the package's old `src`, `README.md` and `CHANGELOG.md` back, keep today's project files and test setup, and give `package.json` its old `engines` and `exports`, with the new version. Delete the pending changesets, and write the changelog entry by hand: steps 3 to 5 don't apply. Turn off newer lint rules for the old source rather than rewriting it. A Node.js floor `main` has dropped has to be supported again, in a commit of its own (`check-package`, `swc-compile` and the floor checks each name what they miss). Check that the packed tarball differs from the published one only by the fix, and that every other public package's version is already on npm, since `publish` releases any that isn't.
3. When cutting from a tag that predates release branches, its CI won't run on them, so make the first commit a small hand port. A cherry-pick conflicts, and nothing more is needed for a one-off:
   - `ci.yml`: add `release/*` to `on.push.branches`, and let the `publish` job's `if` accept `refs/heads/release/*`
   - `ci.yml`: if its `Tag releases` step pushes with `GITHUB_TOKEN`, push to the `RELEASE_TAG_TOKEN` URL as the current step does, and set `persist-credentials: false` on the job's checkout, or the checkout's credential is used instead (a release branch's workflows differ from main's, so `GITHUB_TOKEN`'s push would be refused after npm has published). Keep how the step reads the publish output: its format changed, and the current step's parsing finds nothing in the old one, silently tagging nothing
   - `dagger/main.go`: add `--tag release-<major>` to the `npm publish` command, or npm refuses a version below `latest`
4. Apply the fix and a changeset, and delete any pending changesets the tag already had. Don't fix unrelated breakage from age. Rerun a timeout in an unrelated package first, as old tags keep their flaky tests; remove a package whose unrelated tests really no longer pass from the branch instead.
5. Run `changeset version` on the branch, the one place to run it by hand: the `version` job is `main` only. Check that only the intended packages were bumped.
6. Allow that one branch to use the `npm` environment. Do it before pushing: without it, `publish` fails at the environment and nothing is released.

   ```bash
   gh api --method POST repos/{owner}/{repo}/environments/npm/deployment-branch-policies \
     -f name='release/<package>-<major>.x' -f type=branch
   ```

7. Run `test-ci`, `dagger-test` and `dagger api call publish --dry-run`, then push the branch, or open a PR into it to have the change reviewed. Any push to the branch runs `test`, then `floors`, then `publish`.
8. Once CI passes, `publish` uses the `release-<major>` dist-tag and pushes the release tag. Check that the output says `published` for what you expected and nothing else. The version can take a minute or two to appear on npm. `version`, `docs` and `nx-cache` stay `main` only, so the docs site is untouched.
9. Remove the branch from the environment, and delete the branch; its release tag keeps the code. Don't merge it into `main`.

   ```bash
   gh api repos/{owner}/{repo}/environments/npm/deployment-branch-policies
   gh api --method DELETE repos/{owner}/{repo}/environments/npm/deployment-branch-policies/<id>
   ```

No npm settings change: a trusted publisher names the repository, workflow file (`ci.yml`) and environment (`npm`), not a branch, so keep publishing in that job. Don't publish from a machine: it has no provenance, which consumers using pnpm's `trustPolicy: no-downgrade` reject.

For a vulnerability that isn't public yet, develop the fix in a [private security advisory fork](https://docs.github.com/en/code-security/security-advisories/working-with-repository-security-advisories/collaborating-in-a-temporary-private-fork-to-resolve-a-repository-security-vulnerability), test locally, then merge and publish together.

## Module Structure

The Go module `ci`, with the module `release` nested in it:

```
dagger/
├── main.go        ← pipeline definition
├── release/       ← `@leyman/dagger-release`: what a release decides, tested apart from the engine
├── dagger-module.toml  ← the module's name, and where its entrypoint is
├── dagger.gen.go, dagger.dispatch.gen.go, .dagger-generated.json, internal/  ← generated by Dagger, and committed
├── project.json   ← `@leyman/dagger-ci`, so `verify` formats, lints and compiles it
└── go.mod
```

Two files at the repository's root belong to it: `dagger.toml` makes `ci` the module `dagger api call` runs, names the Go SDK that generates its code, and holds the Dagger version everything else is written from (`targetVersion`), and `dagger.lock` holds the commits those resolved to.

The toolchain isn't defined here: `New` takes `.devcontainer/Dockerfile` as an argument of its own (the source leaves `.devcontainer` out), and `base` builds its `ci` stage with a build context of only that file. So a tool's version, checksum or install changes in the Dockerfile, for both images at once, and an edit anywhere in the Dockerfile reruns every function. `publishTarballs` builds the `node` stage too, for npm. `main.go` pins only what the devcontainer has no stage for: the services, the Playwright server and the support floors' images.

`verify` catches a mistake in `main.go` before the next CI run. It has no tests or coverage gate, since unit tests of pipeline wiring would test the Dagger SDK and every CI run exercises it. `release` has both: it takes file contents and functions rather than Dagger types, so its tests run with `go test` and a `net/http/httptest` registry, and its `verify` holds it to 100% coverage. `go.mod` requires it through a local `replace`. The API `main.go` calls is `dagger.io/dagger/core`, a dependency in `go.mod` that `dagger generate` keeps at `targetVersion`. What Dagger generates is only the module's entrypoint (`internal/dagger/entrypoint`, from which the engine reads its types without running it) and the code that dispatches calls to it. It is committed, because the engine doesn't load a module without it: the [`dagger-generate`](../nx-tasks-reference/checks.md#dagger-generate) target writes it locally, and [`dagger-generated.yml`](../../../.github/workflows/dagger-generated.yml) runs `dagger check --generated=true` when a Dagger file changes, which fails when it is stale (`dagger-test` runs it too). Every exec and service in `main.go` sets `DisableDaggerInDagger`, since a container can otherwise call the engine, and what runs in them includes code from the registry. Its modules come from `go mod download` in a layer of their own, and `GOPROXY=off` keeps everything after it from reaching the network.

If Dagger fails but `test-ci` passes locally, suspect an environment difference: a file that is gitignored or untracked, a file in a directory `New` excludes from the source (`.claude`, `.devcontainer`, `.github`, `.vscode`), or a service setting that differs from the devcontainer's sidecar. Changing that exclude list means updating `ciExcluded` in `docs/.vitepress/config.ts` and `docs/scripts/populate-docs.mjs` too, and the `generated` argument of `Test`. What can't run inside Dagger runs from the checkout first, in the `test` job: `check-parity`, `populate-versions.mjs` (which only checks with `CI` set), `check-fork-manifest` and `link-skills.mjs --check`.
