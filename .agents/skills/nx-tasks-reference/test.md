# Tests and coverage

The targets that run a project's tests and report their coverage. Part of the [Nx task reference](./SKILL.md).

### `mocha-unit-test`

Clears its coverage directory, then runs Mocha unit tests from `./dist-test/unit/**/*.spec.*js`, recording V8 coverage. A test or hook gets 2 seconds, or `MOCHA_TIMEOUT` milliseconds where that is set, as CI does (see the [testing skill](../testing/SKILL.md)); the variable is an input, so a result under one timeout isn't replayed under another. Mocha's config is the shared [`mocharc.js`](../../../leyman/configs/mocharc.js), so a suite that tested nothing fails (see the [testing skill](../testing/SKILL.md#suites-that-test-nothing)).

**Add when:** The package has unit tests in `test/unit/`. Add to virtually all packages.

### `mocha-integration-test`

Clears its coverage directory, then runs Mocha integration tests from `./dist-test/integration/**/*.spec.*js`, recording V8 coverage. A test or hook gets 10 seconds, or `MOCHA_TIMEOUT` milliseconds as in `mocha-unit-test`. The config is the same.

**Add when:** The package has integration tests in `test/integration/`.

### `vectors-test`

Runs `./dist-test/vectors/check.js`, which fails unless the committed test vectors are what the project's generator computes (the project's `generate-vectors` target rewrites them). Runs in `test:run`. It is not a unit test because the generator samples cases with fast-check, whose values change between versions: the check holds only with the lockfile's version, while `lowest-suites` runs the unit suites on the lowest version a peer range allows.

**Add when:** The project generates its test vectors from randomly sampled cases, e.g. `lamassu`.

### `script-test`

Runs the tests of `leyman/main`'s own scripts, `leyman/main/test/*.test.mjs`, with Node's test runner. The scripts are plain JavaScript that Nx and its checks load as they are, so their tests are too, and there is no coverage to report.
<!-- fork-manifest:when docs-site -->
`@leyman/docs` has it for `docs/test/*.test.mjs`, which run `populate-docs` on a copy of the repository. Uncached there, as that script reads every project's README and `package.json`.
<!-- fork-manifest:end -->

**Add when:** Never: only these have it.

<!-- fork-manifest:when vitest -->

### `vitest-unit-test`

Clears its coverage directory, then runs Vitest unit tests from `./dist-test/unit/**/*.spec.js`, recording V8 coverage, using the shared [`vitest.config.js`](../../../leyman/configs/vitest.config.js), read from the package's installed `@leyman/configs`.

The shared config runs pre-compiled tests with native `import` and the `threads` pool (so C8 can collect V8 coverage), and sets `sequence.hooks: "list"` (required by `vitest-chain`).

**Add when:** The package tests with Vitest instead of Mocha (e.g. `vitest-chain`). Use instead of `mocha-unit-test`.

<!-- fork-manifest:end -->

<!-- fork-manifest:when rust -->

### `rust-test`

Runs the crate's tests under `cargo llvm-cov`, writing a summary to `coverage/llvm-cov.json` (gitignored). Native only, so a file compiled just for WASM isn't counted: keep logic out of it. Inferred (see [Rust projects](./SKILL.md#rust-projects)).

**Add when:** Never: inferred for a crate with a `tests/` directory.

<!-- fork-manifest:end -->

<!-- fork-manifest:when go -->

### `go-test`

Runs `go test -count=1 -cover ./...`, writing Go's coverage profile to `cover.out` (gitignored). Inferred by gonx (see [Go projects](./SKILL.md#go-projects)). Hashes `^dependency-files` too, since a Go module can `//go:embed` files (like `data/`) that gonx's `goSource` input does not cover, and `^rustSource`, for a crate's `.wasm` it embeds from `dist/` (see `demos/blake3-go`).

`-count=1` turns off Go's own cache of test results, which [doesn't recheck files outside the module](https://github.com/golang/go/blob/go1.25.0/src/cmd/go/internal/test/test.go), so it replays a pass after test vectors in another project change. Nx's cache hashes them. Pass it to a `go test` run by hand too.

**Add when:** Never: inferred for every Go project.

<!-- fork-manifest:end -->

<!-- fork-manifest:when rust -->

### `rust-coverage-report`

Fails unless `rust-test` covered 100% of functions, lines and regions (`scripts/nx/rust-coverage-report.sh`), like `coverage-report`.

**Add when:** Rust projects with tests.

<!-- fork-manifest:end -->

<!-- fork-manifest:when go -->

### `go-coverage-report`

Fails unless `go-test`'s `cover.out` shows 100% coverage (`scripts/nx/go-coverage-report.sh`), as `coverage-report` does for TypeScript. Runs in `test:report`.

**Add when:** Go projects with tests.

<!-- fork-manifest:end -->

### `coverage-report`

Validates 100% coverage using only the C8 data from this project's own test targets ([`coverage-report.sh`](../../../leyman/nx-plugin/scripts/coverage-report.sh)). Runs in `test:report`, after the test suites. Coverage from dependents' tests does not count. A source no test loads counts as uncovered, except one that only declares types, so a types file needs no test. So does a callback no test calls, even on a line that ran: test it, or put `/* c8 ignore next */` with a reason above it.

**Add when:** The package has any test target.

<!-- fork-manifest:repo-only -->

### `mutation-test`

Runs StrykerJS mutation testing on the package with [`leyman-mutation`](../../../leyman/mutation/README.md), which derives the configuration from the package's layout (`src/` mutated, the Mocha specs of `test/unit/` and `test/integration/` run, SWC-only build in a sandbox under the OS temporary directory). Bound to no stage and never cached: it is run by hand, its result depends on timing, and a score is read, not enforced. So it is defined in full in each `project.json` that has it, not in `targetDefaults`, which [`check-nx-targets`](./workspace-checks.md#check-nx-targets) keeps to bound targets. It depends on `^build` and `@leyman/mutation`'s `build`, not the package's own. When and how to run it, and how to triage what it finds: the [testing skill](../testing/SKILL.md#mutation-testing).

**Add when:** Opting a package with Mocha tests into mutation testing, copying the definition from `tools/haywire/project.json`.

<!-- fork-manifest:end -->
