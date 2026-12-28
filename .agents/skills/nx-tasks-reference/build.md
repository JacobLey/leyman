# Generated files and builds

The targets that write a project's generated files, compile it, or fetch what its tests need. Part of the [Nx task reference](./SKILL.md).

### `barrelify`

Rewrites `index.ts` files that contain an `// AUTO-BARREL` marker with correct re-export statements. The target passes `--write` when `CI` is empty. Without it the command checks: it writes nothing, and fails if a barrel is out of date.

**Add when:** The package has any `index.ts` files marked with `// AUTO-BARREL`. A package `barrelify` depends on can't have this target, as that would be a cycle: it keeps the marker and writes the file by hand, and `e2e/published-entrypoints` fails if the file is out of date.

### `populate-docs`

Only in `@leyman/docs`: runs [`docs/scripts/populate-docs.mjs`](../../../docs/scripts/populate-docs.mjs), which writes the generated docs pages (each demo's page, each `why.md`) and the tables in `AGENTS.md`, the READMEs and the skills (see the [docs-site skill](../docs-site/SKILL.md)). In CI it only checks. It runs in `prepare:generate`, before `vitepress-build` reads the pages, so a new demo's page is written before the site builds. Uncached: it reads every project's README and `package.json`.

<!-- fork-manifest:when dagger -->

### `populate-versions`

Writes each version pinned in several files from its one source (`leyman/main/scripts/populate-versions.mjs`): the Dagger version from `engineVersion` in `dagger/dagger-module.toml` into `ARG DAGGER_VERSION` in `.devcontainer/Dockerfile` and `DAGGER_VERSION` in the workflows' `env`. Each copy is one line, found by its name and rewritten in place, so the rest of those files stays hand-written; a copy it can't find fails. A new workflow with the line is written too. In CI it only checks, naming the file and line of each copy that differs. Runs in `prepare:generate`. Uncached: it reads a handful of small files. It skips inside Dagger, whose source leaves out `.devcontainer` and `.github`, so CI's `test` job runs the script from the checkout before Dagger starts.

**Add when:** Never: only `@leyman/main` has it. A new copy, or a new version with one source, goes in the script's `versions`.

<!-- fork-manifest:end -->

<!-- fork-manifest:repo-only -->

### `check-docs-reviewed`

Only in `@leyman/docs`: runs [`docs/scripts/docs-reviewed.mjs`](../../../docs/scripts/docs-reviewed.mjs) `--check`, which fails when a documented package's public surface changed since its hand-written pages were last reviewed, naming the files that changed and the pages to read (see the [docs-site skill](../docs-site/SKILL.md#keeping-pages-in-sync)). The surface is each source's README, `WHY-*.md` and the declarations reachable from its `exports` (also into workspace packages with no pages of their own), plus the `surface` globs in `projects.ts` (which must cover a CLI's flags); each file's hash is recorded in `reviewed.txt` beside the pages. Runs in `check:lint`, after the packages are built, since it reads their declarations. Uncached: its inputs are spread over every documented package and the globs in `projects.ts`, and it takes about 0.2 s.

`nx run @leyman/docs:docs-reviewed -- <slug>...` records the current surface once the pages have been read, edited or not. It depends on `^build`, and no other target writes `reviewed.txt`.

<!-- fork-manifest:end -->

### `schema-snapshot`

Keeps `schema.sql` of what the package's Postgres migrations build, with [`pg-dolly-schema`](../../../apps/pg-dolly-schema/): migrates an empty database on the `postgres` sidecar (Dagger's service in CI), dumps its schema, and writes `schema.sql`. The target passes `--write` when `CI` is empty. Without it the command only checks, failing if the committed file is stale. Tests build their databases from it with [`pg-dolly`](../../../tools/pg-dolly/) (see the [testing skill](../testing/SKILL.md#postgres-tests)).

The package devDepends on `pg-dolly-schema` and sets its own migrate command, in `env` (never as an option: Nx passes options in double quotes, where the shell would expand `$DATABASE_URL` too early):

```json
"schema-snapshot": { "options": { "env": { "PG_DOLLY_SCHEMA_MIGRATE": "drizzle-kit migrate" } } }
```

Hashes `src/`, `migrations/`, `schema.sql`, dependencies' builds, `postgres` (`pg_dump --version` and the server's version, `psql "$DATABASE_URL" -XtAc 'SHOW server_version'`) and `CI`. Migrations elsewhere, or a migrate tool's config file outside `src/` (e.g. `drizzle.config.js`), go in the project's own `inputs` (this repo's Drizzle packages add `drizzle.config.js`). The command runs before the package is built, so a TypeScript migrate script runs with Node's type stripping (`node migrate.ts`), not from `dist/`.

**Add when:** The package has Postgres migrations.

<!-- fork-manifest:when go -->

### `genever-go`

Writes Go types from a JSON Schema file or OpenAPI document with [genever-go](../../../apps/genever/go/), by running the project's `//go:generate go tool genever ...` directives (`go generate -run '^//go:generate go tool genever ' ./...`, so other directives don't run). The directive names the input, the package and `--signed`, and the module requires genever-go as a `tool`, with `replace` directives to the workspace copies of it and its dependencies. It ends with `--write=$GENEVER_WRITE`, which the target sets to `true` when `CI` is empty and `false` otherwise (`go generate` runs no shell, but replaces variables). With `false`, genever-go only checks, failing if the committed file is stale. An edited signed file fails everywhere.

Hashes the project's `go-project` (which includes the generated file and the Go version), `^go-project`, `^dependency-files` (an input such as a spec project's `out/openapi.json`) and `CI`. Each project declares its generated files as `outputs`, so a cache hit restores one that was deleted. List `@leyman/genever-go` under `implicitDependencies`, since gonx infers dependencies from imports, not `tool` directives. The generated file says `Code generated ... DO NOT EDIT.`, which golangci-lint's `generated: lax` leaves out of lint and formatting. See `demos/openapi/go`.

**Add when:** A Go project generates types with genever-go.

<!-- fork-manifest:end -->

### `update-ts-references`

Keep `tsconfig.json` `references` in sync with the package's inter-package dependencies.

**Add when:** The package has a `tsconfig.json`.

### `tsc`

Clears `./dist` ([`clean-dist.sh`](../../../leyman/nx-plugin/scripts/clean-dist.sh)), then compiles TypeScript using SWC (fast transpilation) and `tsc` (declaration file generation + type checking). SWC runs through [`swc-compile.sh`](../../../leyman/nx-plugin/scripts/swc-compile.sh), which only adds its `.mts` and `.cts` passes for a package that has those files. Clearing `dist` inside the target means it only happens on a cache miss.

Last, [`check-dist.sh`](../../../leyman/nx-plugin/scripts/check-dist.sh) fails the target unless `dist` has one script and one declaration for each source, so Nx never caches a build that another one emptied meanwhile.

The clear keeps `tsconfig.tsbuildinfo` and the declarations while the declarations match the current sources, so `tsc` only redoes what changed. Never delete a declaration and keep the build info: `tsc` trusts the build info, doesn't write the file again, and still passes.

Output goes to `./dist`.

A package using content mappers runs [`trusted-tsc`](../../../apps/trusted-tsc/) by setting `"options": { "env": { "TSC": "trusted-tsc" } }` on both this and `tsc-test`.

**Add when:** Add to all TypeScript packages (has `tsconfig.json`).

<!-- fork-manifest:when docs-site -->

### `vitepress-build`

Builds a [VitePress](https://vitepress.dev/) site from `src/` into `./dist`, clearing it first.

Dependencies' builds are inputs, since the docs site type-checks its examples against them (see [`docs/README.md`](../../../docs/README.md)).

**Add when:** The project is a VitePress site. Only `docs/` today.

<!-- fork-manifest:end -->

### `tsc-test`

Deletes `./dist-test`, compiles `test/` into it with SWC, then type-checks the tests with `tsc -p ./test` (no emit; `test/tsconfig.json` extends the shared [`@leyman/configs/tsconfig.test.json`](../../../leyman/configs/tsconfig.test.json)). Runs in `test:compile`, after the package's own build, so tests are type-checked against its published `.d.ts` exactly as a consumer would see them.

**Add when:** The package has tests. Add whenever `mocha-unit-test`, `mocha-integration-test`, or `vitest-unit-test` is present.

### `populate-files`

Generates static output files by running `load-populate-files` against `./dist/file-content.js`. Expects the package to export a default array of `PopulateFileParams` from `src/file-content.ts`. Output goes to `./out`. The files are recorded in `./out/.generated.json` (a populate-files manifest), so a hand edit to them fails the next run, and `--clean` only removes files a previous run wrote. The target passes `--write` when `CI` is empty. Without it the command checks: it writes nothing, and fails if a file is out of date. Commit the manifest, and exclude it from `files` in `package.json` (`"!out/.generated.json"`).

This is also the route for types generated from a schema: call `genever()` from `src/file-content.ts`, as [`demos/openapi/spec`](../../../demos/openapi/spec/src/file-content.ts) does, so the schema is an input through the package's own build.

**Add when:** The package defines a `src/file-content.ts` file.

### `generate-validators`

Generates a module of pre-built validators with `juniper-validator`'s `standaloneModule`, by running the project's `test/generate-validators.ts` (with Node.js directly), which writes `generated/validators.js` and its `.d.ts`. Runs in `build:run`, after the dependencies the script imports are built, and clears `generated/` first. `generated/` is gitignored: never commit or edit it. Hashes the script, `package.json`, the dependencies' builds and the Node.js version, with `generated/` as its output. The test targets hash the generated files through their own `inputs` (`{ "dependentTasksOutputFiles": "**/generated/**/*", "transitive": true }`), since `dependency-builds` only matches `dist/`. See `e2e/juniper-validator-standalone`.

**Add when:** A project imports validators generated from Juniper schemas.

### `sync-injected`

Mirrors the package's published files (`pnpm pack --dry-run`) into its injected copies in `node_modules/.pnpm` ([`sync-injected.mjs`](../../../leyman/nx-plugin/scripts/sync-injected.mjs)). Workspace dependencies are installed as copies (`injectWorkspacePackages`), made at install time, so without this dependents would keep seeing the `dist/` from the last `pnpm install`. Never cached: it must also run when `tsc` is a cache hit, since restoring `dist/` doesn't update the copies.

Also writes `.package-surface/<project>/package-surface.json` (gitignored): `package.json` without the fields listed as inert in the script. Dependents hash this rather than the file. Fields are listed as inert rather than consumed, so a new field invalidates until someone decides it can't matter.

A build outside Nx (e.g. running `tsc` directly) doesn't sync. Run the package's `build`, or `pnpm install`, which also refreshes every copy.

**Add when:** Every package with `tsc`.

<!-- fork-manifest:when playwright -->

### `playwright-install`

Downloads the Chromium, Firefox and WebKit builds for the project's Playwright version (`playwright install`), to `PLAYWRIGHT_BROWSERS_PATH`. Runs in `test:compile`, before the test suites. Never cached: the browsers live outside the workspace, and it is a quick no-op once they are downloaded. Their system libraries need root, so they come from the devcontainer image instead (see the [devcontainer skill](../devcontainer/SKILL.md)). Downloads nothing when `PW_TEST_CONNECT_WS_ENDPOINT` names a Playwright server to connect to, as in the Dagger pipeline, whose `playwright` service has every browser and its libraries.

**Add when:** The package's tests drive browsers with Playwright.

<!-- fork-manifest:end -->

### `fetch-suites`

Downloads the external test suites pinned in the project's `test/suites.json` (a URL and the tarball's sha256 each) into its gitignored `.suites/`, with its `test/fetch-suites.ts` (run by Node.js directly). Runs in `test:compile`, before the test suites. Cached, with only the tarballs as outputs: a fresh checkout, or a Dagger run, restores them from the Nx cache instead of the network, and the script skips any tarball already holding the pinned hash. A download is checked against its hash before it is kept. Tests extract a tarball into a temporary directory of their own, so the suite's files never enter the workspace or a cache input.

**Add when:** The package's tests run a large third-party suite that has no npm package, e.g. `e2e/xenever-oracle` (the W3C XSD and XML suites).

### `xmllint-verdicts`

Runs the W3C XML Schema suite that `fetch-suites` downloaded through libxml2's xmllint, and writes what it says of each group to the project's gitignored `.verdicts/xsdtests.json`, with its compiled `test/xmllint-verdicts.ts`. Runs in `test:fixtures`, between `test:compile` and the test suites, one of which compares xenever with the verdicts. Cached apart from that test because it takes minutes of CPU and nothing of xenever goes into it: its inputs are `test/suites.json`, the script, each file of `test/lib/` the script imports, and the installed `xmllint-wasm` and `@rgrove/parse-xml`. A file or package the script starts to import must be added to them in `nx.json`, and must not be xenever: the project's `test/integration/verdict-inputs.spec.ts` reads the script's imports and fails on a difference.

**Add when:** Only `e2e/xenever-oracle` has it. Another comparison with a slow reference whose answers don't depend on the package under test can bind a target of its own to `test:fixtures`; its test names the output as a `dependentTasksOutputFiles` input.

<!-- fork-manifest:when rust -->

### `rust-wasm`

Builds the crate for `wasm32-unknown-unknown` into `dist/`: with its JavaScript bindings (`wasm-bindgen --target web`) when the crate depends on `wasm-bindgen`, and otherwise the bare `.wasm`, for a host that calls its exports itself, such as Go through wazero (see `demos/blake3-go`). Runs in `build:run`, like `tsc`. The build removes the toolchain's path from the output, so it gives the same bytes wherever it runs. Inferred (see [Rust projects](./SKILL.md#rust-projects)).

**Add when:** Never: inferred for a crate that depends on `wasm-bindgen` or builds a `cdylib`.

<!-- fork-manifest:end -->
