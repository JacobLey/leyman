---
name: testing
description: Writing and running tests (Mocha, mocha-chain, Sinon, C8)
---

# Testing

> Config: [`../../../nx.json`](../../../nx.json) (targets: `mocha-unit-test`, `mocha-integration-test`, `vitest-unit-test`, `coverage-report`) · [`c8rc.json`](../../../leyman/configs/c8rc.json) · [`mocharc.js`](../../../leyman/configs/mocharc.js)

## Running

```bash
test-only   # build + test (no lint), stops on first failure
test-ci     # verify: lint + build + test + coverage-report — what CI runs
```

Tests run against compiled `dist/`, so a test run always rebuilds first (cached when unchanged).

To run one test, use the play button in VS Code ([`vscode-tests`](../../../leyman/vscode-tests/README.md)), or the commands in the [debugging skill](../debugging/SKILL.md#running-a-single-test-file). Which run fits which edit: [Scoping a run](../nx-run-tasks/SKILL.md#scoping-a-run).

## Coverage

100% lines, statements, functions and branches, enforced by `coverage-report` as the last step of `test` (`test:report`). An incomplete package fails `test`.

Coverage is per package: only the package's own tests count, not tests of packages that depend on it.

100% is the floor, not the goal: two `if`s are fully covered by two tests but have four paths, and a default parameter or a `?.` that no test reaches isn't reported at all, as V8 doesn't record it. If code is hard to cover, first try controlling its real inputs: write fixtures to a temp dir, or run the CLI as a subprocess (coverage of child processes counts). Reach for `haywire` DI only when the real dependency can't be put into the needed state (see "Dependency injection" in the [coding-patterns skill](../coding-patterns/SKILL.md#dependency-injection-when-to-use-it-when-not-to)). Never reach into internals instead.

Checks that span packages, which no single package can test, go in a test-only package under `e2e/` (see [create-package](../create-package/SKILL.md#e2e-packages)). These have no source of their own, so no coverage report.

Packages whose job is talking to a service (e.g. leyman's [`lease-cache`](../../../tools/lease-cache/) on Valkey, and demos in `demos/`, see [create-package](../create-package/SKILL.md#demo-packages)) test against the real service, running as a devcontainer sidecar and a Dagger service, rather than a mock. A mock could only assume how the service behaves, and that behavior (atomicity, expiry) is what these packages rely on. Each test isolates its keys (e.g. by a unique prefix) rather than clearing the shared service.

The services, at the same hostnames in the devcontainer and in Dagger's `Test`:

| Service  | Reached at                                                             | Isolation                                                                                                                                                                                  |
| -------- | ---------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Valkey   | `valkey:6379`                                                          | A unique key prefix per test                                                                                                                                                               |
| Postgres | `DATABASE_URL` (`postgres://postgres:postgres@postgres:5432/postgres`) | A database of its own per test, never the shared `postgres` database. Keep each test's pool small (a few connections): tests across parallel Nx tasks share the server's `max_connections` |

AWS Emulator (DynamoDB and other AWS APIs) is no sidecar: it serves only HTTPS with a certificate for `localhost`, so each suite that needs it starts its own with [`aws-emulator-launch`](../../../tools/aws-emulator-launch/) (a dev dependency in TypeScript, a `require` with a `replace` in Go), which returns its endpoint, region, keys and CA, and stops it when done (e.g. [`idempotency-keys`' helper](../../../tools/idempotency-keys/ts/test/helpers/dynamodb.ts)). The helper catches its "could not run" error to say to rebuild the devcontainer. Add the `aws-emulator` named input to the test target, so it reruns when the emulator's version changes. It holds everything in memory, so a suite creates the tables it uses.

Declare its hooks inside the function a suite calls, as that helper does: a hook at the top level of a shared module stops the emulator after a process's first test file, and under `mocha --parallel` the next one finds it gone. An emulator starts in well under a second, but takes about 3 s to make a DynamoDB table active, so that decides how many suites should share one: create it in an outer suite, and only for suites that use it.

Without the service a test needs, it fails rather than skipping. Neither service keeps data across restarts, so a test sets up everything it relies on.

### Postgres tests

Get each test's database from [`pg-dolly`](../../../tools/pg-dolly/) (a dev dependency): a clone of a template built from the package's committed `schema.sql`, which the [`schema-snapshot`](../nx-tasks-reference/build.md#schema-snapshot) target keeps up to date with its migrations. `pg-dolly` itself works with any runner; in this repo, follow its README's [mocha-chain pattern](../../../tools/pg-dolly/README.md#in-tests):

- `test/helpers/database.ts` exports a `withDatabase()` fixture, called inside each suite that needs one. It connects in a `before` and closes in its `after`, gets the template in a second `before`, clones it in `beforeEach`, and keeps a failed test's database (`database.keep()`) in `afterEach`, so it can be inspected (`psql` with the printed name).
- Every hook is inside `withDatabase()`, none at the top level of the module. A process evaluates the helper once, so a hook there is a root hook of the first test file to import it: under `mocha --parallel`, the tests of every other file in that process fail with a `HookOrderError`. A connection per suite costs about 10 ms, and the template is still built only once: whichever process asks first builds it, and the others find it on the server.
- The test connects with the package's own client code, from `database.url`, with a small pool, and closes it in `afterEach`.
- Data a test starts from is inserted by the test (or a fixture builder next to it). Don't assert values the database makes up (`now()`, generated ids) unless the test passes them in.

<!-- fork-manifest:repo-only -->

## Mutation testing

Coverage only proves code ran. Mutation testing ([`@leyman/mutation`](../../../leyman/mutation/README.md), on StrykerJS) changes the source one small edit at a time and checks that some test fails on each change; a change no test notices (a survivor) is a missing test, dead code, or an equivalent mutant. Run it on demand, never as a gate: after a large refactor, before a major version, or when auditing a package's tests. It is in no lifecycle stage, isn't cached, and takes from seconds (static-emitter, lease-cache) to about two minutes (haywire).

A package opts in with the `mutation-test` target in its `project.json` (see [nx-tasks-reference](../nx-tasks-reference/test.md#mutation-test)), then:

```bash
nx run haywire:mutation-test
nx run haywire:mutation-test -- --mutate src/lib/identifier.ts   # one file, to re-check a fix
```

It prints each survivor as a diff and the paths of its HTML and JSON reports, under `$TMPDIR/leyman-mutation/<package>/reports/`. Triage each survivor: add the test that fails on it, remove the code if nothing can observe it (when that changes nothing public), or leave it as equivalent with the reason in the commit. The package's [README](../../../leyman/mutation/README.md#reading-the-results) explains the statuses and why a score can't be a threshold.

<!-- fork-manifest:end -->

## Suites that test nothing

The Mocha targets run with [`mocharc.js`](../../../leyman/configs/mocharc.js), which fails a suite that Mocha alone would pass without having tested it:

- **No tests**, such as a loop over cases that came out empty, or a `--grep` that matches none.
- **A `.only`**, on a test or a suite. It fails locally too, as a pass is cached and shared. To run one test, pass its title: `nx run <project>:mocha-unit-test -- --grep "my test name"`, or run Mocha on the spec, as in the [debugging skill](../debugging/SKILL.md#running-a-single-test-file). The error's stack names the line with the `.only`.
- **A promise that rejects with nothing handling it.** Await it, or handle it where it is made. A rejection handled only after a timer or I/O has run counts as unhandled, so attach the handler at once: `const failed = expect(promise).to.be.rejected;`, then `await failed` later.
- **A process that ends before Mocha does**: a `process.exit()` in the code under test, or a top-level `await` in a spec that never settles.

## Layout

```
test/unit/          ← mirrors src/ (src/lib/foo.ts → test/unit/lib/foo.spec.ts)
test/integration/   ← user-level workflows (CLI runs, real file system), not per-file
test/data/          ← fixtures (any file type)
test/tsconfig.json  ← { "extends": "@leyman/configs/tsconfig.test.json", "references": [{ "path": ".." }] }
```

The reference to the package's own project is for the editor: tests import the package by name, which resolves to its `dist/`, and builds delete and rewrite `dist/`. With the reference, the language server reads `src/` instead, so a rebuild doesn't break types in open test files. `tsc -p ./test` still checks against `dist/`. e2e packages have no project of their own to reference.

Not every file needs its own spec; files exercised as a side effect of other tests are fine.

Unit tests keep Mocha's 2s timeout. Integration tests get 10s, since starting processes is slow on a loaded machine. Give a test more with `this.timeout()` when it runs something heavier, like Nx or a bundler.

Those two apply on a developer's machine, where a test's time is the test's. CI sets `MOCHA_TIMEOUT` to 30s for both (in `base`, [`dagger/main.go`](../../../dagger/main.go)), which only catches a test that hangs: its shared runners take 3–7 times as long while every package's tests run at once, and by how much changes from run to run. A `this.timeout()` in a test still wins there, so give one enough for CI, not for the devcontainer.

So a slow test fails locally or not at all, and CI won't catch one that got slower. A unit test over about 300ms locally is worth a look: make it do less first (fewer cases, smaller inputs, setup shared in a `before`). When the work is the point of the test, as in a property test over hundreds of cases, give it a longer timeout explicitly with the reason. When the time is the library's own, fix the library: a longer timeout hides it from every caller.

Property tests ([fast-check](https://fast-check.dev/)) pass a fixed `seed` and an explicit `numRuns`, so a failure reproduces and the test's cost is chosen, not inherited from a default.

Never make a test depend on how long something takes. Assert on order or state, not elapsed time: timers fire in order of expiry, and a timer callback runs only after pending promises settle.

Tests are compiled into `dist-test/` (`tsc-test`) and run against the package's real `dist/`, type-checked against its published `.d.ts`. Paths built from `import.meta.dirname` resolve inside `dist-test/`, so use `../../test/data/...` to reach source fixtures.

## Importing the code under test

- **Public API first**: import the package by its own name (`import { identifier } from 'haywire'`). This tests what consumers get.
- **Internals only when needed**: edge cases that are impractical to reach through the public API import `#internal/<path in dist>` (e.g. `#internal/lib/barrel.js`), mapped in `package.json`:

  ```json
  "imports": { "#internal/*": "./dist/*" }
  ```

  Reuse an existing `#alias` when the package already defines one for that file.
- **Test helpers and fixtures by subpath, not `../`**: `import-x/no-relative-parent-imports` rejects `../helpers.js`, so map the compiled tests and import from there (`import { api } from '#test/data/api.js'`):

  ```json
  "imports": { "#internal/*": "./dist/*", "#test/*": "./dist-test/*" }
  ```

  `tsconfig.test.json` sets `rootDir` and `outDir` so TypeScript reads `#test/...` from `test/`. `src/` likewise imports its own files outside the current folder as `#internal/...`.
- `import-x/no-relative-parent-imports` rejects `../../src/...`, which would load a second copy of the module (breaking `instanceof` and singletons) and skip the published types.

## Libraries

- **[`mocha-chain`](../../../tools/test-chain/mocha-chain/)** — import `suite`, `test`, `beforeEach`, etc. from here instead of using Mocha globals. How to write tests with it, and why a chained hook still runs for every test in its suite: the [`mocha-chain` skill](../mocha-chain/SKILL.md), which the package ships. Use `vitest-chain` + the `vitest-unit-test` target only for Vitest-specific packages.
- **[`@leyman/expect`](../../../leyman/expect/)** — `import { expect } from '@leyman/expect'`. Chai with `chai-as-promised` registered. Depend on it (dev) instead of `chai`.
- **`expect-type`** — `expectTypeOf(...)` for compile-time type assertions alongside runtime ones.
- **Sinon** — stubs to inject via DI, only for dependencies that actually need DI (not file system or console access). Restore after every test:

```ts
import { verifyAndRestore } from 'sinon';
import { afterEach } from 'mocha-chain';

afterEach(() => {
    verifyAndRestore();
});
```

See the "Tests" sections of the [coding-patterns skill](../coding-patterns/SKILL.md) for how to write individual tests.
