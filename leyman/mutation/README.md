# @leyman/mutation

Runs StrykerJS mutation testing on a package of this workspace, with a config derived from the package's layout.

Test coverage says which lines ran during the tests, not whether any test would notice them change. Mutation testing checks that second part: it changes the source one small edit at a time (a `>` becomes `>=`, a condition becomes `true`, a call is removed), runs the tests against each change (a "mutant"), and reports the mutants no test failed on. A mutant that survives is either a test that's missing, code that does nothing, or a change that can't be told apart from the original.

Every package here has 100% coverage, so a survivor is never code that didn't run. It is a line that ran without any test checking what it did: an error message never asserted, a promise never awaited by a test, a check that a later check makes redundant.

`@leyman/mutation` runs [StrykerJS](https://stryker-mutator.io/) on one package at a time, with the configuration worked out from the package's files, so a package opts in with one target and nothing else. It's on demand: a run takes seconds to minutes and its result needs judgment, so it is in no stage of the lifecycle and never in `verify`.

## Running it

A package opts in with a `mutation-test` target in its `project.json`:

```json
"mutation-test": {
  "executor": "nx:run-commands",
  "cache": false,
  "dependsOn": ["^build", { "projects": ["@leyman/mutation"], "target": "build" }],
  "options": { "commands": ["leyman-mutation"], "color": true, "cwd": "{projectRoot}" }
}
```

Then:

```sh
nx run haywire:mutation-test
nx run haywire:mutation-test -- --mutate src/lib/identifier.ts        # one file
nx run haywire:mutation-test -- --mutate src/lib/identifier.ts:250-280 # some of its lines
```

Run it after a large refactor, before a major version, or when auditing a package's tests. Results aren't cached: the run depends on timing (StrykerJS times out a mutant from how long the tests took), and a cached score would hide that.

The package's dependencies must be built (the target's `dependsOn` sees to that), but not the package itself: StrykerJS copies it into a sandbox and builds the mutated copy there.

## What it runs

`leyman-mutation`, in the package's directory, runs StrykerJS with:

- `src/**/*.{ts,mts,cts}` mutated, or only the files given with `--mutate`.
- The Mocha specs of whichever of `test/unit/` and `test/integration/` the package has, compiled to `dist-test/` as `tsc-test` compiles them. Services such as Valkey are reached as in the normal tests.
- A build with SWC only: StrykerJS puts every mutant into the source at once behind switches, and that source doesn't type-check, so `tsc` is never run. [`scripts/build-sandbox.sh`](./scripts/build-sandbox.sh) links the package's `node_modules` into the sandbox and compiles `src/` to `dist/` and `test/` to `dist-test/`.
- Per-test coverage, so each mutant only runs the tests that reached it, and 4 workers (`--concurrency` sets another number, for a machine shared with other heavy work).
- One Mocha instance per worker, which runs the suites again for every mutant (StrykerJS calls `run()` again rather than starting a process), so root `before` and `after` hooks run once per mutant: a root hook that starts a database client or an emulator starts one for every mutant, and its `after` hook must stop that one. A worker StrykerJS ends (after a timeout, or at the end) is killed with its process tree, but one that crashes leaves its children to their own timeouts.
- No Mocha timeout: the runner always sets it to 0, and StrykerJS ends a mutant that makes a test hang by its own timeout instead.

Everything a run writes is under the OS's temporary directory (`$TMPDIR`, or `/tmp`), in `leyman-mutation/<package name>/` (a scope's `/` becomes `+`), never in the package:

| Path                    | What                                                                                                                                                      |
| ----------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `sandboxes/sandbox-*`   | The copy StrykerJS mutates. Deleted after a run that completes, kept after one that fails, for debugging                                                  |
| `reports/mutation.html` | A page per source file, each mutant marked on its line with its status and the tests that covered it                                                      |
| `reports/mutation.json` | The same results in the [mutation testing report schema](https://github.com/stryker-mutator/mutation-testing-elements/tree/master/packages/report-schema) |

The terminal shows each surviving mutant as a diff, then a score table per file, then the paths of both reports.

## Reading the results

Each mutant ends in one status:

| Status        | Meaning                                                                                      | Counts as             |
| ------------- | -------------------------------------------------------------------------------------------- | --------------------- |
| Killed        | A test failed                                                                                | Detected              |
| Timeout       | The tests ran past StrykerJS's timeout (an infinite loop, a promise that never settles)      | Detected              |
| Survived      | Every test that reached it passed                                                            | Undetected            |
| No coverage   | No test reached it. With 100% coverage, there should be none                                 | Undetected            |
| Runtime error | It threw before a test ran, usually while a spec file loaded (a module built at suite level) | Left out of the score |

The score is detected over detected plus undetected. Runtime errors are left out, though in practice the suite would catch them: a spec that can't load fails.

### Triage

Go through the survivors one at a time. Each one is one of:

1. **A missing test.** The mutant changes behavior a user could see: an error's message or fields, a value returned, an order of events. Write the test that fails on it, through the public API as usual.
2. **Dead code.** Nothing could ever observe the change: an early return the next check covers anyway, bookkeeping no reader uses. Remove the code, when that changes nothing public.
3. **An equivalent mutant.** The change can't be told apart from the original by any test, but the code is still worth keeping: a memo flag that only skips repeated work, a defensive guard against an input the types rule out, a `delete` that only frees memory. Leave it, and say why in the commit (or a comment, when the code doesn't already make it clear).

To re-check after a fix, run only that file with `--mutate`.

### Why the score isn't a gate

A score could fail a build below some threshold, but equivalent mutants make any threshold arbitrary. They are a part of every codebase that varies by package (memo flags, guards and cleanup that tests can't observe): haywire stays at 96% with each of its 53 survivors judged equivalent, while lease-cache reaches 100%. Raising a score past the equivalent mutants means testing internals or deleting useful guards, which makes the code worse. So the number is for comparing a package with itself between runs, and each survivor is read, not counted.

## Limits

- StrykerJS doesn't mutate code inside strings, such as lease-cache's Lua scripts: those get a few whole-script mutants at most, so a score covers the TypeScript only.
- Only Mocha suites run. A package tested with Vitest can't opt in yet.
- A value a module builds on first use and keeps, such as juniper-validator's lazily decoded Unicode tables, is built during the first tests a worker runs and kept for every mutant after: ES modules aren't reloaded between mutants. Mutants of the code that builds it never run, and survive wrongly.
- A spec that imports the code under test only inside a test (`await import()` in the test body) hides StrykerJS's view of which mutants run as modules load, so mutants of top-level definitions survive wrongly. Import at the top of the spec, as tests here do.
- Every mutant runs against one copy of the package, so a test that writes into it (a generated-fixture test that rewrites a stale file) leaves the mutant's output for the next mutant to be compared with. `leyman-mutation` sets `LEYMAN_MUTATION=1` for the tests it runs: skip such writes when it is set.
- Code that only runs in a process the tests spawn (a CLI's command handlers, an Nx executor run through `nx`) shows as no coverage: the mutants are switched on in the worker, not the child. Such a package's score is low however well its CLI tests check it. Compare the score over covered code, and test the logic under the CLI in-process where it's worth it.
- StrykerJS makes no mutants inside an `as` expression: a function written as `(async () => { ... }) as Launch` gets none at all. Declare the function, then cast it, so its body is mutated.
- A mutant reached in a suite's `before` hook is charged to the test that ran just before that hook, so with per-test coverage it is only checked by that test, which usually doesn't look at it, and survives wrongly. Build what a suite's tests check inside those tests, or in a `beforeEach`.

## Its own tests

`nx run @leyman/mutation:test` covers the config and the command line up to where StrykerJS starts. `nx run @leyman/mutation:stryker-test` runs StrykerJS on a small fixture package and checks the report. It is in no stage of the lifecycle, for the same reasons as `mutation-test`, so run it after changing this package or updating StrykerJS. Since only that run reaches the last lines of the command, the package has no `coverage-report`.
