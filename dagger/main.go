// CI pipeline for the leyman monorepo.
//
// Nx decides what to build and test; this module only provides a clean, pinned environment to run it in.
//
// It has no tests of its own, as those would test the Dagger SDK: every CI run exercises it. `verify` still formats,
// lints and compiles it.
package main

import (
	"context"
	"dagger/ci/internal/dagger"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/url"
	"path"
	"slices"
	"sort"
	"strings"
	"time"

	"golang.org/x/sync/errgroup"
)

// Keep in sync with `.devcontainer/Dockerfile` (see the devcontainer skill).
const (
	// debian:trixie-slim, the Debian release the Node and Go images are built on. The CI image starts from it and copies
	// in Node, pnpm and Go last, so bumping one doesn't rerun the apt installs.
	debianImage = "debian:trixie-slim@sha256:62bd423aeee912639ca8ee681c2b762cb3e25137e0a92b20be455898a9f034ad"
	// node:26.13.0-trixie-slim.
	nodeImage = "node:26.13.0-trixie-slim@sha256:e4db4c914bf8ad241bd24804fc25d272d89bad97e68cdc8a1414862790a02c39"
	// Outside the lockfile, so `minimumReleaseAge` can't check it: only bump to a release at least 7 days old.
	pnpmVersion = "12.29.0"
	// Keep in sync with `playwright` in `pnpm-workspace.yaml`: a client connects only to a server of its own version.
	playwrightVersion = "1.65.2"
	// mcr.microsoft.com/playwright:v1.65.2-noble, with every browser and its system libraries, for tests to connect to.
	// Keep its version in sync with `playwrightVersion`.
	playwrightImage = "mcr.microsoft.com/playwright:v1.65.2-noble@sha256:d25b33f3d4d72b7cdc149823ebe8ced8df5d9cd2ceb543cfc92e1bfac071d2e5"
	// golang:1.27.3-trixie.
	// Only its Go toolchain is copied into the Node image, for projects written in Go.
	// The same Go minor as the Dagger engine (`GolangVersion` in its `engine/distconsts/consts.go`), which builds this
	// module. Keep in sync with `GO_IMAGE` in `.devcontainer/Dockerfile`.
	goImage = "golang:1.27.3-trixie@sha256:fbb7ae40b62ff8afe31662df570d39b4f5052ac32b90dae8e60d7657a20a74f4"
	// Downloaded with the Go toolchain, at a release at least 7 days old. Checksums are of each release's
	// `linux-*.tar.gz`: amd64 for CI, arm64 for `dagger-test` on a Mac.
	golangciLintVersion     = "2.15.0"
	golangciLintAmd64Sha256 = "9b7fe6a6bf6334b98decf8d86b11415ea7889afdabdd1959fdce23af2a9ebcea"
	golangciLintArm64Sha256 = "b4d8f17068b35ee6060cc2f69a16fb48740d706fbba81661c318649c114a6998"
	// rust:1.99.1-trixie.
	// Only its toolchain is copied into the Node image, for projects written in Rust.
	rustImage = "rust:1.99.1-trixie@sha256:09027f873d45b8ecd1dc86f1fa13b7a62b875c961f017a0e331267b350430137"
	// Downloaded with the toolchain, at a release at least 7 days old. Compiling these two takes over 2 minutes of every CI
	// job. Checksums are of each release's `*-unknown-linux-musl.tar.gz`: amd64 for CI, arm64 for `dagger-test` on a Mac.
	cargoLlvmCovVersion     = "0.9.1"
	cargoLlvmCovAmd64Sha256 = "3fca950394a3c49457657c158b1619cec8dfd2647ae5b48746734c0ab969a522"
	cargoLlvmCovArm64Sha256 = "49c0085628392a8d727c4464d91ec417c613c5015f5197cd16d5c05aa3fb5ad1"
	// Must match the `wasm-bindgen` crate in `Cargo.lock`.
	wasmBindgenVersion     = "0.2.129"
	wasmBindgenAmd64Sha256 = "82d12bb940e2d4e72e0d5605387fc1b8ca179044e012b620f0ce4e7440e8320e"
	wasmBindgenArm64Sha256 = "2ed4351c35dd9440308bbb02767d47ea278efe851a52465300f3c94f5b6c2a87"
	// ghcr.io/opentofu/opentofu:1.13.2-minimal, for `infra/`. Keep in sync with `TOFU_IMAGE` in `.devcontainer/Dockerfile`.
	tofuImage = "ghcr.io/opentofu/opentofu:1.13.2-minimal@sha256:622dc6bb98b105c18f53cf419ab64a4f3b88bd9f8c16cc978cf89e4202f4613f"
	// valkey/valkey:9.1.2-trixie. The `valkey` service in `.devcontainer/docker-compose.yml` pins the same, which
	// `check-parity` checks.
	valkeyImage = "valkey/valkey:9.1.2-trixie@sha256:418652cfb58ef879d4978c33553735d7147016032d5aefaa14c828e611eb9dfd"
	// postgres:18.6-trixie. The `postgres` service in `.devcontainer/docker-compose.yml` pins the same, which
	// `check-parity` checks.
	postgresImage = "postgres:18.6-trixie@sha256:74935e72241653ca55e0414067e6d8763aceb8a810eb51b452253ec3dcfc4336"
	// openfga/openfga:v1.23.1 and ghcr.io/cerbos/cerbos:0.58.0, for lamassu's comparison report only: they run in
	// `ComparisonReport` and nowhere else, with no devcontainer sidecar. Only bump to a release at least 7 days old.
	openfgaImage = "openfga/openfga:v1.23.1@sha256:f13741663ffebe9ad606fe9f6ed8b38120f55555cf91cdc6e7f322f642517f54"
	cerbosImage  = "ghcr.io/cerbos/cerbos:0.58.0@sha256:ef8fcc8b7a1b67fab17023113947b8f549a6225abca6cd693725242ad09322b4"
	// Client tools (`psql`, `pg_dump`) from the PostgreSQL apt repository: `pg_dump` must be at least the server's
	// major version. Keep in sync with `POSTGRES_MAJOR` in `.devcontainer/Dockerfile`.
	postgresMajor = "18"
	// AWS Emulator, a local server for AWS APIs (DynamoDB...), for tests to spawn. Only bump to a release at least 7 days
	// old, from https://downloads.aws.com/aws-emulator/packages/aws-emulator/LTS/versions.json (`1.0.290.1` there is
	// `1.0.290` here). Keep in sync with `AWS_EMULATOR_VERSION` in `.devcontainer/Dockerfile`.
	awsEmulatorVersion = "1.0.290"
	// The fingerprint of the key AWS signs the emulator's packages with, from
	// https://docs.aws.amazon.com/emulator/latest/userguide/getting-started-linux.html. Keep in sync with
	// `.devcontainer/Dockerfile`.
	awsEmulatorKeyFingerprint = "98BCF336A3BE53B734E967C52E5BF49BD940F624"
)

// One image per support floor: the exact oldest Node.js a published package's `engines.node` allows (`>=24` is
// 24.0.0), in version order. Must cover every floor a published package declares, or `floor-test` and `floor-suites`
// in `e2e/published-entrypoints` fail naming the floor that has no image. Only each image's `node` binary is used, so
// `-bookworm-slim` stands in for releases older than trixie.
func nodeFloorImages() []struct{ version, image string } {
	return []struct{ version, image string }{
		{"22.12.0", "node:22.12.0-bookworm-slim@sha256:35531c52ce27b6575d69755c73e65d4468dba93a25644eed56dc12879cae9213"},
		{"22.13.0", "node:22.13.0-bookworm-slim@sha256:f5a0871ab03b035c58bdb3007c3d177b001c2145c18e81817b71624dcf7d8bff"},
		{"24.0.0", "node:24.0.0-bookworm-slim@sha256:7b0f9cbb3f88da0e67873be5efcf38ce79ea25cfbb4986fad55a446af484e7c9"},
		{"24.15.0", "node:24.15.0-trixie-slim@sha256:291be77873bc04731968cacf82f0fcef17cee8cf200c6b6951e2bcab41560eb7"},
		{"24.22.1", "node:24.22.1-trixie-slim@sha256:89c5244bc22a9bc3287d89ebc7e49b9cb5bb84cd40e6175ac3421d5a9f68b95a"},
	}
}

// One image per Go support floor: the Go minor a released Go module's `go` directive names, at that minor's newest
// patch release (patch releases only fix bugs and security issues, so the minor sets which APIs a module may use). Must
// cover every minor a released module's directive names, or `goFloorTest` fails naming the module that has none. Only
// each image's Go toolchain is used.
func goFloorImages() []struct{ version, image string } {
	return []struct{ version, image string }{
		{"1.24", "golang:1.24.13-trixie@sha256:5835f052b784aa39f2fe9070def3568605c8bc3fcd810f10402066348b61e716"},
		{"1.25", "golang:1.25.14-trixie@sha256:2c4c60ef415fbfa5e90300722293bef36c5e63fae17570ce18f580af933dbd73"},
	}
}

const (
	workdir    = "/workspace"
	storeDir   = "/pnpm-store"
	goModCache = "/go-mod-cache"
	cacheDir   = "/pnpm-cache"
	tarballDir = "/tarballs"
	goRoot     = "/usr/local/go"
	rustupHome = "/usr/local/rustup"
	cargoHome  = "/usr/local/cargo"
	pnpmDir    = "/usr/local/pnpm"
	// Where the devcontainer installs AWS Emulator too.
	awsEmulatorDir = "/opt/aws-emulator"
	npmRegistry    = "https://registry.npmjs.org"
	// Same as the devcontainer's. A fixed password: the service only lives as long as the test run.
	//nolint:gosec // Not a secret, as above
	databaseURL = "postgres://postgres:postgres@postgres:5432/postgres"
)

type Ci struct {
	// Repository source, filtered by .gitignore
	Source *dagger.Directory
}

func New(
	// Repository root
	// +defaultPath="/"
	// Skip uploading the largest ignored paths; .gitignore is applied in full below
	// +ignore=["/.git", "/.claude-config", "**/node_modules", "/.pnpm-store", "/.nx/*", "!/.nx/installation", "/.coverage", "/.package-surface", "**/dist", "**/dist-test", "**/coverage"]
	source *dagger.Directory,
) *Ci {
	return &Ci{
		Source: source.Filter(dagger.DirectoryFilterOpts{
			Gitignore: true,
			// Version controlled, but irrelevant to CI. Excluding them keeps unrelated edits from invalidating the cache.
			// The docs build skips its existence check for registry paths in these directories (`ciExcluded` in
			// `docs/.vitepress/config.ts`), and `docs/scripts/populate-docs.mjs` skips the generated files in them
			// (its own `ciExcluded`), which `Floors` checks from its `generated` argument instead, so keep the lists and
			// that argument in step.
			Exclude: []string{
				".git",
				".agents",
				".claude",
				".devcontainer",
				".github",
				".vscode",
				// Root files only: patterns are relative to the root, and a leading slash never matches
				"AGENTS.md",
				"CLAUDE.md",
				"README.md",
			},
		}).
			// With the code `dagger develop` generates, which is gitignored, so `verify` can compile this module
			WithDirectory("dagger", dag.CurrentModule().Source()),
	}
}

// Prove the fork manifest by using it: `leyman/main/scripts/audit-fork-manifest.mjs`, from the source `New` leaves
// the manifest's files out of. It resolves dependencies from the registry, and a passing run has nothing to do with this
// module's inputs, so every call runs it.
func (m *Ci) ForkManifestAudit(
	ctx context.Context,
	// Repository root
	// +defaultPath="/"
	// +ignore=["/.git", "/.claude-config", "**/node_modules", "/.pnpm-store", "/.nx/*", "!/.nx/installation", "/.coverage", "/.package-surface", "**/dist", "**/dist-test", "**/coverage"]
	source *dagger.Directory,
) error {
	_, err := m.base().
		// In a worktree, `.git` is a file that the ignore above doesn't reach, naming a directory that isn't here
		WithDirectory(workdir, source.Filter(dagger.DirectoryFilterOpts{Gitignore: true, Exclude: []string{".git"}})).
		WithExec([]string{"sh", "-c", "apt-get update && apt-get install --yes --no-install-recommends git"}).
		// The script lists what Git would commit, which only needs the ignore rules, and records the commit it copied from
		WithExec([]string{"sh", "-c", "git init --quiet && git add --all && git -c user.name=audit -c user.email=audit@localhost commit --quiet --message snapshot"}).
		WithEnvVariable("CACHE_BUSTER", time.Now().String()).
		WithExec([]string{"node", "leyman/main/scripts/audit-fork-manifest.mjs"}).
		Sync(ctx)

	return err
}

// Prove the getting-started page by running it: `leyman/main/scripts/audit-starter.mjs`, which runs the page's commands
// in a new workspace with the published packages. Like `ForkManifestAudit`, it resolves from the registry, so every call
// runs it.
func (m *Ci) StarterAudit(
	ctx context.Context,
	// Repository root
	// +defaultPath="/"
	// +ignore=["/.git", "/.claude-config", "**/node_modules", "/.pnpm-store", "/.nx/*", "!/.nx/installation", "/.coverage", "/.package-surface", "**/dist", "**/dist-test", "**/coverage"]
	source *dagger.Directory,
) error {
	_, err := m.base().
		// Only the page and the script: the workspace it makes installs everything else from the registry
		WithFile(workdir+"/docs/src/framework/getting-started.md", source.File("docs/src/framework/getting-started.md")).
		WithFile(workdir+"/leyman/main/scripts/audit-starter.mjs", source.File("leyman/main/scripts/audit-starter.mjs")).
		// The page starts with `git init`
		WithExec([]string{"sh", "-c", "apt-get update && apt-get install --yes --no-install-recommends git"}).
		WithEnvVariable("CACHE_BUSTER", time.Now().String()).
		WithExec([]string{"node", "leyman/main/scripts/audit-starter.mjs"}).
		Sync(ctx)

	return err
}

// Run the tests: install, build, then every project's `test-ci` (lint, tests and coverage). The support floor and
// generated config checks run in `Floors`, a separate CI job, so they never compete with the tests for CPU.
func (m *Ci) Test(
	ctx context.Context,
	// Nx remote cache server to share task results with (e.g. `tcp://localhost:3000`, see `.devcontainer/nx-cache-server.mjs`).
	// Omitted, every task runs.
	// +optional
	nxCache *dagger.Service,
	// After the tests, also run each published package's test suites on the exact oldest Node.js its `engines`
	// allows (`floor-suites` in `e2e/published-entrypoints`), never cached. Nightly only, as it reruns every suite.
	// +optional
	floorSuites bool,
	// After the tests, also run each published package's test suites with the lowest version of each third-party
	// dependency and peer its ranges allow (`lowest-suites` in `e2e/published-entrypoints`), never cached. Nightly
	// only, as it reinstalls from the registry and reruns suites.
	// +optional
	lowestSuites bool,
) error {
	tested := m.built(nxCache).
		WithServiceBinding("valkey", valkeyService()).
		// Browser tests connect to it rather than launching their own, so `playwright-install` downloads none
		WithServiceBinding("playwright", playwrightService()).
		WithEnvVariable("PW_TEST_CONNECT_WS_ENDPOINT", "ws://playwright:3000/").
		WithExec([]string{"test-ci"})
	if floorSuites {
		// Reuses the tests `test-ci` compiled, and its services. Nx and pnpm stay on the toolchain's Node.js
		tested = withNodeFloors(tested).
			WithExec([]string{"nx", "run", "@leyman/e2e-published-entrypoints:floor-suites"})
	}

	if lowestSuites {
		// Also reuses the compiled tests and services. It reinstalls with overrides, from the registry, and restores
		// the lockfile's install afterwards
		tested = tested.
			WithExec([]string{"nx", "run", "@leyman/e2e-published-entrypoints:lowest-suites"})
	}

	_, err := tested.Sync(ctx)

	return err
}

// Check the support floors and generated config: install, build, then in parallel verify the generated files `New`
// leaves out of the source are up to date and the Nx commands the skills name exist, check published entry points
// import on their oldest supported Node.js and their types check on the oldest supported TypeScript, and test released
// Go modules on their oldest supported Go. `verify`, which `Test` runs, checks the generated lifecycle config.
//
// Separate from `Test` so CI runs it on its own runner: `floor-types` runs a `tsc` per CPU for minutes, which next
// to `test-ci` slowed tests past their timeouts.
func (m *Ci) Floors(
	ctx context.Context,
	// Nx remote cache server to share task results with (e.g. `tcp://localhost:3000`, see `.devcontainer/nx-cache-server.mjs`).
	// Omitted, every task runs.
	// +optional
	nxCache *dagger.Service,
	// The files `docs/scripts/populate-docs.mjs` generates in the paths `New` leaves out of the source (its
	// `ciExcluded`), and the skills `AGENTS.md`'s table is generated from (whose Nx commands are checked too), and only
	// those, so editing anything else there never invalidates this call. A file it generates there that is missing from
	// this list fails the check as out of date, as does a missing skill, so the list can't fall behind silently.
	// +defaultPath="/"
	// +ignore=["*", "!AGENTS.md", "!README.md", "!.agents/skills/*/SKILL.md", "!.github/ISSUE_TEMPLATE/bug_report.yml", "!.github/ISSUE_TEMPLATE/feature_request.yml"]
	generated *dagger.Directory,
) error {
	built := m.built(nxCache)

	group, ctx := errgroup.WithContext(ctx)
	group.Go(func() error {
		// `build` already ran it on the rest. With these files present, it checks them too (`CI` is set, so a file that
		// would change fails it). On the built workspace: it needs `populate-files`, `generated-signature` and Biome.
		// Then the Nx commands the skills name, which need the project graph: the rest of `check-skill-references` runs
		// before Dagger, from the checkout, as this source has no `.git`
		_, err := built.
			WithDirectory(workdir, generated).
			WithExec([]string{"node", "docs/scripts/populate-docs.mjs"}).
			WithExec([]string{"node", "leyman/main/scripts/check-skill-references.mjs", "--only-nx-targets"}).
			Sync(ctx)

		return err
	})
	group.Go(func() error {
		// Imports each published package's entry points on the exact oldest Node.js its `engines` allows. Everything
		// else, Nx and pnpm included, stays on the toolchain's Node.js.
		// Then checks their declarations and type tests on the TypeScript floor (and the declarations on the newest).
		_, err := withNodeFloors(built).
			WithExec([]string{"nx", "run", "@leyman/e2e-published-entrypoints:floor-test"}).
			WithExec([]string{"nx", "run", "@leyman/e2e-published-entrypoints:floor-types"}).
			Sync(ctx)

		return err
	})
	group.Go(func() error {
		// Tests each released Go module on the oldest Go its `go` directive allows. Everything else stays on the
		// toolchain's Go. Some modules' tests run against Valkey, as in `Test` (Postgres is already bound)
		_, err := withGoFloors(built).
			WithServiceBinding("valkey", valkeyService()).
			WithExec([]string{"sh", "-c", goFloorTest}).
			Sync(ctx)

		return err
	})

	return group.Wait()
}

// Adds the `node` binary of each support floor in `nodeFloorImages` at `/opt/node-floors/<version>/bin/node`, and
// that directory at `NODE_FLOORS`.
func withNodeFloors(ctr *dagger.Container) *dagger.Container {
	for _, floor := range nodeFloorImages() {
		ctr = ctr.WithFile(
			"/opt/node-floors/"+floor.version+"/bin/node",
			dag.Container().From(floor.image).File("/usr/local/bin/node"),
		)
	}

	return ctr.WithEnvVariable("NODE_FLOORS", "/opt/node-floors")
}

// Adds the Go toolchain of each support floor in `goFloorImages` at `/opt/go-floors/<minor>`, and that directory at
// `GO_FLOORS`.
func withGoFloors(ctr *dagger.Container) *dagger.Container {
	for _, floor := range goFloorImages() {
		ctr = ctr.WithDirectory("/opt/go-floors/"+floor.version, dag.Container().From(floor.image).Directory(goRoot))
	}

	return ctr.WithEnvVariable("GO_FLOORS", "/opt/go-floors")
}

// goFloorTest runs the tests of each released Go module (one with a VERSION) with the Go minor its `go` directive
// names, since vetting with a newer Go doesn't catch a newer standard library's APIs and behaviour. A module whose
// minor has no toolchain in `goFloorImages` fails, rather than going untested.
const goFloorTest = `set -e
for version in $(find . -name VERSION -not -path '*/node_modules/*' | sort); do
	directory=$(dirname "$version")
	if [ ! -f "$directory/go.mod" ]; then
		continue
	fi
	floor=$(sed -n 's/^go \([0-9]*\.[0-9]*\).*$/\1/p' "$directory/go.mod")
	if [ -z "$floor" ]; then
		echo "$directory/go.mod has no go directive" >&2
		exit 1
	fi
	if [ ! -x "$GO_FLOORS/$floor/bin/go" ]; then
		echo "No Go $floor toolchain for $directory: add an image to goFloorImages in dagger/main.go" >&2
		exit 1
	fi
	echo "Testing $directory on Go $floor"
	(cd "$directory" && "$GO_FLOORS/$floor/bin/go" test ./...)
done`

// Build the documentation site (`docs/`), type-checking every example, ready to deploy as static files.
//
// Export it (`docs export --path ./site`) to upload to GitHub Pages.
func (m *Ci) Docs(
	// Nx remote cache server to share task results with, as for `test`. Omitted, every task runs.
	// +optional
	nxCache *dagger.Service,
) *dagger.Directory {
	return withPostgres(withNxCache(m.installed(m.Source.WithoutDirectory(".changeset")), nxCache)).
		WithExec([]string{"nx", "run", "@leyman/docs:build"}).
		Directory(workdir + "/docs/dist")
}

// Run genever, genever-go, xenever, lease-cache, juniper and lamassu, and the tools each is compared to, through the
// same probes, scenarios or cases, for the reports on the docs site (`e2e/genever-comparison`,
// `e2e/genever-go-comparison`, `e2e/xenever-comparison`, `e2e/lease-cache-comparison`, `e2e/juniper-comparison`,
// `e2e/lamassu-comparison`): `genever.json`, `genever-go.json`, `xenever.json`, `lease-cache.json`, `juniper.json` and
// `lamassu.json`. lease-cache's scenarios run on Valkey, bound as for `test`. lamassu's cases run on Postgres, as for
// `test`, and on OpenFGA and Cerbos, which only this run starts.
//
// Export them (`comparison-report --commit=<sha> export --path ./reports`) to publish them.
func (m *Ci) ComparisonReport(
	// Commit being reported on, since the source here has no `.git`
	commit string,
	// Nx remote cache server to share task results with, as for `test`. Omitted, every task runs.
	// +optional
	nxCache *dagger.Service,
) *dagger.Directory {
	ran := withPostgres(withNxCache(m.installed(m.Source.WithoutDirectory(".changeset")), nxCache)).
		WithServiceBinding("valkey", valkeyService()).
		WithServiceBinding("openfga", openfgaService()).
		WithServiceBinding("cerbos", cerbosService()).
		WithEnvVariable("OPENFGA_URL", "http://openfga:8080").
		WithEnvVariable("OPENFGA_IMAGE", openfgaImage).
		WithEnvVariable("CERBOS_URL", "http://cerbos:3592").
		WithEnvVariable("CERBOS_IMAGE", cerbosImage).
		WithEnvVariable("COMPARISON_COMMIT", commit).
		WithExec([]string{
			"nx", "run-many", "-t", "comparison-report", "--parallel=1", "-p",
			"@leyman/e2e-genever-comparison", "@leyman/e2e-genever-go-comparison", "@leyman/e2e-xenever-comparison",
			"@leyman/e2e-lease-cache-comparison", "@leyman/e2e-juniper-comparison", "@leyman/e2e-lamassu-comparison",
		})

	return dag.Directory().
		WithFile("genever.json", ran.File(workdir+"/e2e/genever-comparison/report/genever.json")).
		WithFile("genever-go.json", ran.File(workdir+"/e2e/genever-go-comparison/report/genever-go.json")).
		WithFile("xenever.json", ran.File(workdir+"/e2e/xenever-comparison/report/xenever.json")).
		WithFile("lease-cache.json", ran.File(workdir+"/e2e/lease-cache-comparison/report/lease-cache.json")).
		WithFile("juniper.json", ran.File(workdir+"/e2e/juniper-comparison/report/juniper.json")).
		WithFile("lamassu.json", ran.File(workdir+"/e2e/lamassu-comparison/report/lamassu.json"))
}

// Deploy the hosted Nx cache's Worker (`infra/nx-cache/worker`) to Cloudflare, with wrangler.
//
// The token may only deploy Workers (OpenTofu creates it, see `infra/nx-cache/tofu`).
func (m *Ci) DeployNxCache(
	ctx context.Context,
	// Cloudflare API token that may deploy Workers
	apiToken *dagger.Secret,
	// Cloudflare account to deploy to
	accountID string,
) (string, error) {
	return m.installed(m.Source.WithoutDirectory(".changeset")).
		WithExec([]string{"nx", "run", "@leyman/nx-cache-worker:build"}).
		WithWorkdir(workdir+"/infra/nx-cache/worker").
		WithSecretVariable("CLOUDFLARE_API_TOKEN", apiToken).
		WithEnvVariable("CLOUDFLARE_ACCOUNT_ID", accountID).
		WithEnvVariable("WRANGLER_SEND_METRICS", "false").
		WithExec([]string{"node_modules/.bin/wrangler", "deploy"}).
		Stdout(ctx)
}

// Apply the committed changesets at HEAD: bump package versions and write changelogs.
//
// Export the result over a checkout of HEAD (`version export --path .`) to open a version PR.
func (m *Ci) Version(
	// Repository with full history; changelogs reference the commit that added each changeset
	// +defaultPath="/"
	repo *dagger.GitRepository,
) *dagger.Changeset {
	tree := repo.Head().Tree(dagger.GitRefTreeOpts{Depth: -1})
	source := tree.WithoutDirectory(".git")

	versioned := m.installed(source).
		WithExec([]string{"sh", "-c", "apt-get update && apt-get install --yes --no-install-recommends git"}).
		WithExec([]string{"git", "config", "--global", "--add", "safe.directory", workdir}).
		WithDirectory(workdir+"/.git", tree.Directory(".git")).
		// `changeset version` fails without pending changesets, which leaves nothing to change (and no version PR)
		WithExec([]string{"sh", "-c", "if ls .changeset/*.md >/dev/null 2>&1; then changeset version; fi"}).
		Directory(workdir).
		Filter(dagger.DirectoryFilterOpts{
			Gitignore: true,
			Exclude:   []string{".git", "**/node_modules"},
		})

	return versioned.Changes(source)
}

// GitHub rejects PR bodies over 65536 characters.
const maxNotesLength = 65000

// Describe what `version` would release, as the body of a version PR: each public package's version bump,
// then the changelog section added for it.
func (m *Ci) VersionNotes(
	ctx context.Context,
	// Repository with full history, as for `version`
	// +defaultPath="/"
	repo *dagger.GitRepository,
) (string, error) {
	changes := m.Version(repo)

	paths, err := changes.ModifiedPaths(ctx)
	if err != nil {
		return "", err
	}

	releases := []release{}

	for _, file := range paths {
		if path.Base(file) != "package.json" {
			continue
		}

		found, err := releaseIn(ctx, changes, file)
		if err != nil {
			return "", err
		}

		if found != nil {
			releases = append(releases, *found)
		}
	}

	// Fails the version job rather than open a version PR whose merge npm would refuse to publish
	for _, found := range releases {
		if err := checkNeverPublished(ctx, found.name, found.to); err != nil {
			return "", err
		}
	}

	return releaseNotes(releases), nil
}

// One package's version bump in a version PR.
type release struct {
	name, from, to, bump, changelog string
}

// What the change to a package.json releases, if anything.
func releaseIn(ctx context.Context, changes *dagger.Changeset, file string) (*release, error) {
	var before, after workspacePackage
	if err := readJSON(ctx, changes.Before().File(file), &before); err != nil {
		return nil, err
	}

	if err := readJSON(ctx, changes.After().File(file), &after); err != nil {
		return nil, err
	}
	// Private packages are only bumped for their internal dependencies, and never published
	if after.Private || before.Version == after.Version {
		return nil, nil //nolint:nilnil // Having nothing to release isn't a failure
	}

	changelog, err := changelogSection(ctx, changes.After(), path.Dir(file), after.Version)
	if err != nil {
		return nil, err
	}

	return &release{after.Name, before.Version, after.Version, bumpType(before.Version, after.Version), changelog}, nil
}

// The summary table, then each package's changelog while they fit in a PR body.
func releaseNotes(releases []release) string {
	bumpRank := func(bump string) int { return slices.Index([]string{"major", "minor", "patch"}, bump) }
	// Biggest bumps first, as they need the most review
	sort.Slice(releases, func(i, j int) bool {
		if rank, other := bumpRank(releases[i].bump), bumpRank(releases[j].bump); rank != other {
			return rank < other
		}

		return releases[i].name < releases[j].name
	})

	summary := make([]string, 0, len(releases)+1)
	summary = append(summary, "Merging this PR publishes the packages below to npm.\n\n| Package | Bump | Version |\n| --- | --- | --- |")
	notes := make([]string, 0, len(releases))

	for _, r := range releases {
		summary = append(summary, fmt.Sprintf("| `%s` | %s | %s → **%s** |", r.name, r.bump, r.from, r.to))
		notes = append(notes, strings.TrimSpace(fmt.Sprintf("## %s@%s\n\n%s", r.name, r.to, r.changelog)))
	}

	body := strings.Join(append([]string{strings.Join(summary, "\n")}, notes...), "\n\n")
	if len(body) > maxNotesLength {
		return strings.Join(summary, "\n") +
			"\n\nThe changelogs are too long to include here; see each package's CHANGELOG.md in this PR."
	}

	return body
}

// The most significant part of a release version that changed: `major`, `minor` or `patch`.
func bumpType(from string, to string) string {
	before, after := strings.Split(from, "."), strings.Split(to, ".")
	for i, bump := range []string{"major", "minor"} {
		if i >= len(before) || i >= len(after) || before[i] != after[i] {
			return bump
		}
	}

	return "patch"
}

func readJSON(ctx context.Context, file *dagger.File, target any) error {
	contents, err := file.Contents(ctx)
	if err != nil {
		return err
	}

	if err := json.Unmarshal([]byte(contents), target); err != nil {
		return fmt.Errorf("parsing %w", err)
	}

	return nil
}

// The body of the `## <version>` section of a package's CHANGELOG.md, if it has one.
func changelogSection(ctx context.Context, dir *dagger.Directory, pkg string, version string) (string, error) {
	file := path.Join(pkg, "CHANGELOG.md")
	if exists, err := dir.Exists(ctx, file); err != nil || !exists {
		return "", err
	}

	changelog, err := dir.File(file).Contents(ctx)
	if err != nil {
		return "", err
	}

	_, section, found := strings.Cut(changelog, "\n## "+version+"\n")
	if !found {
		return "", nil
	}

	if next := strings.Index(section, "\n## "); next != -1 {
		section = section[:next]
	}

	return strings.TrimSpace(section), nil
}

// Publish every public package whose current version is not yet on npm, from a fresh (uncached) build.
//
// Returns a line per package: `published <name>@<version>`, `already published <name>@<version>` when npm refuses the
// version because it already has it, or `failed <name>@<version>: <error>` for the first one npm rejects otherwise,
// after which nothing more is published. A failure is in the output, not an error, so the packages published before it
// are still listed (to be tagged); the caller must fail on a `failed` line.
//
// The registry's version documents lag behind a publish by minutes, so the check for what to publish can miss a
// version a run just before this one published. npm's refusal to publish over it is the authoritative answer: that
// version is done, and the run that published it tagged it, so it is reported apart from `published` and the packages
// after it still publish.
//
// A version below the package's `latest` (a patch to an older major) is published under a `release-<major>` dist-tag,
// so `latest` stays where it is.
//
// Never cached: what needs publishing depends on the registry, not just the inputs.
// +cache="never"
func (m *Ci) Publish(
	ctx context.Context,
	// Pack and validate with `npm publish --dry-run`, without publishing
	// +optional
	dryRun bool,
	// GitHub Actions environment (GITHUB_*, RUNNER_*, ACTIONS_ID_TOKEN_REQUEST_*) as a file bash can source.
	// Lets npm authenticate with trusted publishing (OIDC) and attach provenance.
	// +optional
	githubEnv *dagger.Secret,
) (string, error) {
	if githubEnv == nil && !dryRun {
		return "", errors.New("publishing requires --github-env for npm trusted publishing (or use --dry-run)")
	}

	// Check the registry before building, so pushes with nothing to publish skip the uncached build
	installed := m.installed(m.Source)

	unpublished, err := m.unpublishedPackages(ctx, installed)
	if err != nil {
		return "", err
	}

	if len(unpublished) == 0 {
		return "", nil
	}

	built := withPostgres(installed).WithExec([]string{"nx", "run-many", "-t", "build", "--skip-nx-cache"})

	// pnpm resolves `workspace:` and `catalog:` specifiers while packing. Each package gets its own directory, so
	// its tarball is known by package rather than by file name.
	packer := built
	for i, pkg := range unpublished {
		packer = packer.
			WithWorkdir(pkg.Path).
			WithExec([]string{"pnpm", "pack", "--pack-destination", tarballPath(i)})
	}

	return publishTarballs(ctx, unpublished, packer.Directory(tarballDir), dryRun, githubEnv), nil
}

// Publishes the tarballs with npm, which handles trusted publishing (OIDC) with provenance, up to the first failure.
func publishTarballs(
	ctx context.Context,
	pkgs []workspacePackage,
	tarballs *dagger.Directory,
	dryRun bool,
	githubEnv *dagger.Secret,
) string {
	publisher := dag.Container().
		From(nodeImage).
		WithDirectory(tarballDir, tarballs)

	publishCmd := `npm publish "$1"/*.tgz --access public ${2:+--tag "$2"}`
	if dryRun {
		publishCmd += " --dry-run"
	}

	if githubEnv != nil {
		publisher = publisher.WithMountedSecret("/run/secrets/github-env", githubEnv)
		publishCmd = "set -a && . /run/secrets/github-env && set +a && " + publishCmd + " --provenance"
	}

	results := []string{}

	for i, pkg := range pkgs {
		distTag, err := publishDistTag(ctx, pkg)
		if err == nil {
			_, err = publisher.WithExec([]string{"bash", "-c", publishCmd, "bash", tarballPath(i), distTag}).Sync(ctx)
		}

		if alreadyPublished(err) {
			results = append(results, fmt.Sprintf("already published %s@%s", pkg.Name, pkg.Version))

			continue
		}

		if err != nil {
			// On one line, so it can't be mistaken for another package's result
			results = append(results, fmt.Sprintf("failed %s@%s: %s", pkg.Name, pkg.Version, strings.Join(strings.Fields(err.Error()), " ")))

			break
		}

		results = append(results, fmt.Sprintf("published %s@%s", pkg.Name, pkg.Version))
	}

	return strings.Join(results, "\n")
}

// Whether `npm publish` failed because the registry already has that version, which it refuses with this message
// whatever the tarball holds.
func alreadyPublished(err error) bool {
	var execErr *dagger.ExecError

	return errors.As(err, &execErr) &&
		strings.Contains(execErr.Stderr, "You cannot publish over the previously published versions")
}

// Where `Publish` packs the i-th package.
func tarballPath(i int) string {
	return fmt.Sprintf("%s/%d", tarballDir, i)
}

type workspacePackage struct {
	Name    string `json:"name"`
	Version string `json:"version"`
	Path    string `json:"path"`
	Private bool   `json:"private"`
}

// The workspace installed and built, with Postgres bound, as `Test` and `Floors` start from.
func (m *Ci) built(nxCache *dagger.Service) *dagger.Container {
	// Pending changesets don't affect tests, so keep them from invalidating the cache
	ctr := withNxCache(m.installed(m.Source.WithoutDirectory(".changeset")), nxCache)

	// Some targets run against real services, at the same hostnames as the devcontainer's sidecars
	return withPostgres(ctr).WithExec([]string{"nx", "run-many", "-t", "build"})
}

// Public workspace packages whose current version is not on the registry.
func (m *Ci) unpublishedPackages(ctx context.Context, ctr *dagger.Container) ([]workspacePackage, error) {
	out, err := ctr.WithExec([]string{"pnpm", "ls", "--recursive", "--depth", "-1", "--json"}).Stdout(ctx)
	if err != nil {
		return nil, err
	}

	var pkgs []workspacePackage
	if err := json.Unmarshal([]byte(out), &pkgs); err != nil {
		return nil, fmt.Errorf("parsing workspace packages: %w", err)
	}

	unpublished := []workspacePackage{}

	for _, pkg := range pkgs {
		if pkg.Private {
			continue
		}

		exists, err := versionExists(ctx, pkg)
		if err != nil {
			return nil, err
		}

		if !exists {
			unpublished = append(unpublished, pkg)
		}
	}

	return inDependencyOrder(ctx, ctr, unpublished)
}

// The dependencies a package needs once installed from npm: all but `devDependencies`.
type publishedDependencies struct {
	Dependencies         map[string]string `json:"dependencies"`
	PeerDependencies     map[string]string `json:"peerDependencies"`
	OptionalDependencies map[string]string `json:"optionalDependencies"`
}

// Sorts packages so each comes after the packages it depends on, and otherwise by name. `Publish` stops at the
// first failure, so a package is never published while a dependency it needs isn't.
func inDependencyOrder(ctx context.Context, ctr *dagger.Container, pkgs []workspacePackage) ([]workspacePackage, error) {
	byName := map[string]workspacePackage{}
	for _, pkg := range pkgs {
		byName[pkg.Name] = pkg
	}

	needs, err := dependenciesWithin(ctx, ctr, pkgs, byName)
	if err != nil {
		return nil, err
	}

	sorted := []workspacePackage{}

	done := map[string]bool{}
	for len(sorted) < len(pkgs) {
		ready := readyPackages(byName, needs, done)
		if len(ready) == 0 {
			return nil, fmt.Errorf("workspace packages depend on each other in a cycle: %v", needs)
		}

		for _, name := range ready {
			done[name] = true
			sorted = append(sorted, byName[name])
		}
	}

	return sorted, nil
}

// Each package's dependencies being published with it, as only those can be out of order.
func dependenciesWithin(
	ctx context.Context,
	ctr *dagger.Container,
	pkgs []workspacePackage,
	byName map[string]workspacePackage,
) (map[string][]string, error) {
	needs := map[string][]string{}

	for _, pkg := range pkgs {
		var deps publishedDependencies
		if err := readJSON(ctx, ctr.File(pkg.Path+"/package.json"), &deps); err != nil {
			return nil, err
		}

		for _, group := range []map[string]string{deps.Dependencies, deps.PeerDependencies, deps.OptionalDependencies} {
			for name := range group {
				if _, ok := byName[name]; ok && name != pkg.Name {
					needs[pkg.Name] = append(needs[pkg.Name], name)
				}
			}
		}
	}

	return needs, nil
}

// The packages not yet done whose dependencies all are, by name.
func readyPackages(byName map[string]workspacePackage, needs map[string][]string, done map[string]bool) []string {
	ready := []string{}

	for name := range byName {
		if !done[name] && !slices.ContainsFunc(needs[name], func(dep string) bool { return !done[dep] }) {
			ready = append(ready, name)
		}
	}

	sort.Strings(ready)

	return ready
}

// Fetches a document from the registry: a version or dist-tag of the package, or with `document` empty the package
// document itself. The caller closes the body.
func npmGet(ctx context.Context, name string, document string) (*http.Response, error) {
	address := npmRegistry + "/" + url.PathEscape(name)
	if document != "" {
		address += "/" + document
	}

	req, err := http.NewRequestWithContext(ctx, http.MethodGet, address, nil)
	if err != nil {
		return nil, fmt.Errorf("requesting %s@%s from npm: %w", name, document, err)
	}

	res, err := http.DefaultClient.Do(req)
	if err != nil {
		return nil, fmt.Errorf("requesting %s@%s from npm: %w", name, document, err)
	}

	return res, nil
}

// Whether npm has the package's version. A version npm doesn't serve but once published (and since unpublished, by
// anyone who held the name) is an error: npm never accepts a version number twice, so the package needs another one.
func versionExists(ctx context.Context, pkg workspacePackage) (bool, error) {
	res, err := npmGet(ctx, pkg.Name, pkg.Version)
	if err != nil {
		return false, err
	}
	defer res.Body.Close()

	switch res.StatusCode {
	case http.StatusOK:
		return true, nil
	case http.StatusNotFound:
		return false, checkNeverPublished(ctx, pkg.Name, pkg.Version)
	default:
		return false, fmt.Errorf("checking %s@%s on npm: %s", pkg.Name, pkg.Version, res.Status)
	}
}

// Fails for a version npm has published before, unpublished or not: such a version "can never be reused"
// (https://docs.npmjs.com/cli/v11/commands/npm-unpublish). The package document's `time` keeps a timestamp for every
// version ever published, unpublished ones included, while the version documents 404 for those.
func checkNeverPublished(ctx context.Context, name, version string) error {
	res, err := npmGet(ctx, name, "")
	if err != nil {
		return err
	}
	defer res.Body.Close()

	switch res.StatusCode {
	case http.StatusOK:
	case http.StatusNotFound:
		// The name was never published
		return nil
	default:
		return fmt.Errorf("checking %s's past versions on npm: %s", name, res.Status)
	}

	var doc struct {
		// Strings, except `unpublished`, an object
		Time map[string]json.RawMessage `json:"time"`
	}
	if err := json.NewDecoder(res.Body).Decode(&doc); err != nil {
		return fmt.Errorf("parsing %s's past versions on npm: %w", name, err)
	}

	if _, ok := doc.Time[version]; ok {
		return fmt.Errorf(
			"%s@%s was published to npm before and since unpublished, and npm never accepts a version twice: give it another version",
			name, version,
		)
	}

	return nil
}

// The dist-tag to publish a package's version under. Empty means npm's default, `latest`.
func publishDistTag(ctx context.Context, pkg workspacePackage) (string, error) {
	res, err := npmGet(ctx, pkg.Name, "latest")
	if err != nil {
		return "", err
	}
	defer res.Body.Close()

	switch res.StatusCode {
	case http.StatusOK:
		var latest struct {
			Version string `json:"version"`
		}
		if err := json.NewDecoder(res.Body).Decode(&latest); err != nil {
			return "", fmt.Errorf("parsing latest %s on npm: %w", pkg.Name, err)
		}

		return distTagFor(pkg.Version, latest.Version)
	case http.StatusNotFound:
		// Never published, so nothing to keep `latest` on
		return "", nil
	default:
		return "", fmt.Errorf("checking latest %s on npm: %s", pkg.Name, res.Status)
	}
}

// Empty for a version at or above `latest`, otherwise the dist-tag of its release line: `release-<major>`, or
// `release-0.<minor>` below 1.0, where each minor is its own line. Prerelease suffixes are not compared.
func distTagFor(version string, latest string) (string, error) {
	var current, newest [3]int
	if _, err := fmt.Sscanf(version, "%d.%d.%d", &current[0], &current[1], &current[2]); err != nil {
		return "", fmt.Errorf("parsing version %q: %w", version, err)
	}

	if _, err := fmt.Sscanf(latest, "%d.%d.%d", &newest[0], &newest[1], &newest[2]); err != nil {
		return "", fmt.Errorf("parsing version %q: %w", latest, err)
	}

	if slices.Compare(current[:], newest[:]) >= 0 {
		return "", nil
	}

	if current[0] == 0 {
		return fmt.Sprintf("release-0.%d", current[1]), nil
	}

	return fmt.Sprintf("release-%d", current[0]), nil
}

// Binds Postgres at the devcontainer's hostname, with `DATABASE_URL` pointing at it. Every build needs it, not only
// tests: `prepare` (which the build runs) snapshots schemas from migrations.
func withPostgres(ctr *dagger.Container) *dagger.Container {
	return ctr.
		WithServiceBinding("postgres", postgresService()).
		WithEnvVariable("DATABASE_URL", databaseURL)
}

// Valkey for tests, with nothing persisted, matching the devcontainer's `valkey` sidecar.
func valkeyService() *dagger.Service {
	return dag.Container().
		From(valkeyImage).
		WithExposedPort(6379).
		AsService(dagger.ContainerAsServiceOpts{
			Args: []string{"valkey-server", "--save", "", "--appendonly", "no"},
		})
}

// OpenFGA for lamassu's comparison report, with an in-memory datastore and the server's default limits, which the
// report describes (`ListObjects` returns at most 1,000 objects).
func openfgaService() *dagger.Service {
	return dag.Container().
		From(openfgaImage).
		WithExposedPort(8080).
		AsService(dagger.ContainerAsServiceOpts{
			UseEntrypoint: true,
			Args:          []string{"run", "--datastore-engine", "memory"},
		})
}

// Cerbos's PDP for lamassu's comparison report: an in-memory store the report loads its policies and schema into through
// the admin API (on, with the default credentials, for a PDP that lives as long as the run), and schema enforcement set
// to reject, so a request whose attributes break the schema is denied.
func cerbosService() *dagger.Service {
	return dag.Container().
		From(cerbosImage).
		WithExposedPort(3592).
		AsService(dagger.ContainerAsServiceOpts{
			UseEntrypoint: true,
			Args: []string{
				"server",
				"--set=storage.driver=sqlite3",
				"--set=storage.sqlite3.dsn=:memory:",
				"--set=server.adminAPI.enabled=true",
				"--set=server.httpListenAddr=:3592",
				"--set=schema.enforcement=reject",
			},
		})
}

// A Playwright server, which launches whichever browser a test connects for (chromium, firefox or webkit). The image
// has every browser and the system libraries they need, so the tests' container needs neither.
func playwrightService() *dagger.Service {
	return dag.Container().
		From(playwrightImage).
		WithUser("pwuser").
		WithWorkdir("/home/pwuser").
		WithExposedPort(3000).
		AsService(dagger.ContainerAsServiceOpts{
			Args: []string{"npx", "--yes", "playwright@" + playwrightVersion, "run-server", "--port", "3000", "--host", "0.0.0.0"},
		})
}

// Postgres for tests, with nothing persisted and durability off, matching the devcontainer's `postgres` sidecar.
func postgresService() *dagger.Service {
	return dag.Container().
		From(postgresImage).
		WithEnvVariable("POSTGRES_PASSWORD", "postgres").
		WithMountedTemp("/var/lib/postgresql").
		WithExposedPort(5432).
		AsService(dagger.ContainerAsServiceOpts{
			// The image's entrypoint creates the cluster before starting the server
			UseEntrypoint: true,
			Args: []string{
				"postgres",
				"-c", "fsync=off",
				"-c", "synchronous_commit=off",
				"-c", "full_page_writes=off",
				"-c", "max_connections=500",
			},
		})
}

// Points Nx at a remote cache server, if there is one.
func withNxCache(ctr *dagger.Container, nxCache *dagger.Service) *dagger.Container {
	if nxCache == nil {
		return ctr
	}

	return ctr.
		WithServiceBinding("nx-cache", nxCache).
		WithEnvVariable("NX_SELF_HOSTED_REMOTE_CACHE_SERVER", "http://nx-cache:3000")
}

// Postgres client tools on Debian, with nothing else installed yet.
func system() *dagger.Container {
	return dag.Container().
		From(debianImage).
		WithEnvVariable("CI", "1").
		WithExec([]string{"sh", "-c", "apt-get update" +
			" && apt-get install --yes --no-install-recommends ca-certificates postgresql-common" +
			" && /usr/share/postgresql-common/pgdg/apt.postgresql.org.sh -y" +
			" && apt-get install --yes --no-install-recommends postgresql-client-" + postgresMajor +
			// `cargo test` links with `cc`. Building WASM doesn't need it, with its own bundled linker
			" && apt-get install --yes --no-install-recommends gcc libc6-dev"})
}

// The Go toolchain, with the same golangci-lint release as the devcontainer's.
func goToolchain() *dagger.Container {
	return dag.Container().
		From(goImage).
		WithExec([]string{"sh", "-c", `set -e
case "$(uname -m)" in
	x86_64) arch=amd64 sha256=` + golangciLintAmd64Sha256 + ` ;;
	aarch64) arch=arm64 sha256=` + golangciLintArm64Sha256 + ` ;;
	*) echo "No pinned golangci-lint for $(uname -m)" >&2; exit 1 ;;
esac
release="golangci-lint-` + golangciLintVersion + `-linux-$arch"
curl --fail --silent --show-error --location --retry 3 --output /tmp/golangci-lint.tar.gz \
	"https://github.com/golangci/golangci-lint/releases/download/v` + golangciLintVersion + `/$release.tar.gz"
echo "$sha256  /tmp/golangci-lint.tar.gz" | sha256sum --check --quiet
tar --extract --gzip --file /tmp/golangci-lint.tar.gz --directory ` + goRoot + `/bin --strip-components=1 "$release/golangci-lint"
rm /tmp/golangci-lint.tar.gz`})
}

// The Rust toolchain, with the same components and tools as the devcontainer's, and no crates downloaded. The tools are
// the releases' prebuilt binaries, where the devcontainer compiles the same versions once per image.
func rustToolchain() *dagger.Container {
	return dag.Container().
		From(rustImage).
		WithExec([]string{"sh", "-c", "rustup component add rustfmt clippy llvm-tools-preview" +
			" && rustup target add wasm32-unknown-unknown"}).
		WithExec([]string{"sh", "-c", `set -e
case "$(uname -m)" in
	x86_64) target=x86_64-unknown-linux-musl llvm_cov_sha256=` + cargoLlvmCovAmd64Sha256 + ` wasm_bindgen_sha256=` + wasmBindgenAmd64Sha256 + ` ;;
	aarch64) target=aarch64-unknown-linux-musl llvm_cov_sha256=` + cargoLlvmCovArm64Sha256 + ` wasm_bindgen_sha256=` + wasmBindgenArm64Sha256 + ` ;;
	*) echo "No pinned Rust tools for $(uname -m)" >&2; exit 1 ;;
esac
curl --fail --silent --show-error --location --retry 3 --output /tmp/llvm-cov.tar.gz \
	"https://github.com/taiki-e/cargo-llvm-cov/releases/download/v` + cargoLlvmCovVersion + `/cargo-llvm-cov-$target.tar.gz"
echo "$llvm_cov_sha256  /tmp/llvm-cov.tar.gz" | sha256sum --check --quiet
tar --extract --gzip --file /tmp/llvm-cov.tar.gz --directory ` + cargoHome + `/bin cargo-llvm-cov
curl --fail --silent --show-error --location --retry 3 --output /tmp/wasm-bindgen.tar.gz \
	"https://github.com/wasm-bindgen/wasm-bindgen/releases/download/` + wasmBindgenVersion + `/wasm-bindgen-` + wasmBindgenVersion + `-$target.tar.gz"
echo "$wasm_bindgen_sha256  /tmp/wasm-bindgen.tar.gz" | sha256sum --check --quiet
tar --extract --gzip --file /tmp/wasm-bindgen.tar.gz --directory ` + cargoHome + `/bin --strip-components=1 --wildcards '*/wasm-bindgen' '*/wasm-bindgen-test-runner' '*/wasm2es6js'
rm /tmp/llvm-cov.tar.gz /tmp/wasm-bindgen.tar.gz`})
}

// AWS Emulator's `/opt/aws-emulator`, from its Debian package, once its signature is checked. Only its binary and license
// are kept: the package's only dependency is libc.
func awsEmulator() *dagger.Directory {
	return dag.Container().
		From(debianImage).
		// gpg-agent too: gpg starts it even to import a public key, and the slim image leaves it out
		WithExec([]string{"sh", "-c", "apt-get update && apt-get install --yes --no-install-recommends ca-certificates curl gpg gpg-agent"}).
		WithExec([]string{"sh", "-c", `set -e
cd /tmp
package="aws-emulator_` + awsEmulatorVersion + `-1_$(dpkg --print-architecture).deb"
base_url="https://downloads.aws.com/aws-emulator/packages/aws-emulator/LTS"
curl --fail --silent --show-error --location --retry 3 --remote-name "$base_url/$package" --remote-name "$base_url/$package.sig"
export GNUPGHOME="$(mktemp -d)"
curl --fail --silent --show-error --location --retry 3 https://downloads.aws.com/keys/gpg/current.asc | gpg --batch --quiet --import
gpg --batch --status-fd 1 --verify "$package.sig" "$package" 2>/dev/null \
	| grep --quiet '^\[GNUPG:\] VALIDSIG .* ` + awsEmulatorKeyFingerprint + `$'
dpkg-deb --extract "$package" /tmp/aws-emulator`}).
		Directory("/tmp/aws-emulator/opt/aws-emulator")
}

// Adds Go, Rust, pnpm, Node, OpenTofu and AWS Emulator, matching the devcontainer: last, so bumping one reruns only
// these copies. No npm (as in the devcontainer), so nothing silently depends on it.
func withTools(ctr *dagger.Container) *dagger.Container {
	// pnpm is a native binary, installed with npm and copied in with its package
	pnpm := dag.Container().
		From(nodeImage).
		WithExec([]string{"npm", "install", "--global", "pnpm@" + pnpmVersion}).
		Directory("/usr/local/lib/node_modules/pnpm")
	rust := rustToolchain()

	return ctr.
		WithDirectory(goRoot, goToolchain().Directory(goRoot)).
		WithDirectory(rustupHome, rust.Directory(rustupHome)).
		WithDirectory(cargoHome, rust.Directory(cargoHome)).
		WithEnvVariable("RUSTUP_HOME", rustupHome).
		WithEnvVariable("CARGO_HOME", cargoHome).
		// Crates come from `cargo fetch` alone, see `installed`
		WithEnvVariable("CARGO_NET_OFFLINE", "true").
		// Use the pinned toolchain, never one downloaded for a newer `go` directive in a go.mod
		WithEnvVariable("GOTOOLCHAIN", "local").
		WithEnvVariable("GOMODCACHE", goModCache).
		// Modules come from `go mod download` alone, see `installed`
		WithEnvVariable("GOPROXY", "off").
		WithDirectory(pnpmDir, pnpm).
		WithFile("/usr/local/bin/node", dag.Container().From(nodeImage).File("/usr/local/bin/node")).
		WithFile("/usr/local/bin/tofu", dag.Container().From(tofuImage).File("/usr/local/bin/tofu")).
		WithDirectory(awsEmulatorDir, awsEmulator()).
		// Never report usage from tests
		WithEnvVariable("EMULATOR_TELEMETRY", "off").
		WithEnvVariable("PATH", "${PATH}:"+goRoot+"/bin:"+cargoHome+"/bin:"+pnpmDir+":"+awsEmulatorDir+"/bin", dagger.ContainerWithEnvVariableOpts{Expand: true}).
		WithEnvVariable("pnpm_config_store_dir", storeDir).
		WithEnvVariable("pnpm_config_cache_dir", cacheDir).
		WithWorkdir(workdir)
}

// Node + pnpm + Go + Rust + AWS Emulator + Postgres client tools, matching the devcontainer.
func (m *Ci) base() *dagger.Container {
	return withTools(system())
}

// Workspace with dependencies installed.
//
// Dependencies are fetched from the lockfile alone, so source-only changes reuse the cached fetch layer.
func (m *Ci) installed(source *dagger.Directory) *dagger.Container {
	lockfiles := source.Filter(dagger.DirectoryFilterOpts{
		// `pnpm fetch` applies `patchedDependencies` too
		Include: []string{"pnpm-lock.yaml", "pnpm-workspace.yaml", "patches/**"},
	})

	// Only keep the store and metadata cache: the `node_modules` that `pnpm fetch` leaves behind makes
	// `pnpm install` skip linking projects. The offline install needs the cached metadata to check the
	// lockfile against the supply-chain policies.
	//
	// Injected workspace packages are `directory:` dependencies, which `pnpm fetch` reads even though it has
	// nothing to download for them. Empty directories satisfy it, keeping this layer independent of the source.
	fetched := m.base().
		WithDirectory(workdir, lockfiles).
		WithExec([]string{"sh", "-c", `grep -oE 'resolution: \{directory: [^,]+' pnpm-lock.yaml | cut -d ' ' -f 3 | xargs -r mkdir -p`}).
		WithExec([]string{"pnpm", "fetch"})

	// As with pnpm, crates are fetched from the lockfile alone. Cargo also reads every manifest of the workspace, each of
	// which needs a library to be valid: empty files satisfy it, keeping this layer independent of the source.
	cargoFiles := source.Filter(dagger.DirectoryFilterOpts{
		Include: []string{"Cargo.lock", "**/Cargo.toml"},
	})
	crates := m.base().
		WithDirectory(workdir, cargoFiles).
		WithEnvVariable("CARGO_NET_OFFLINE", "false").
		WithExec([]string{"sh", "-c", `find . -mindepth 2 -name Cargo.toml -execdir sh -c 'mkdir -p src && touch src/lib.rs' \;`}).
		WithExec([]string{"cargo", "fetch", "--locked"})

	// And Go modules, for each module with a `go.sum` (the others download nothing). Every `go.mod` is kept, for the
	// `replace` directives that point at sibling modules.
	goModules := m.base().
		WithDirectory(workdir, source.Filter(dagger.DirectoryFilterOpts{
			Include: []string{"**/go.mod", "**/go.sum"},
			Exclude: []string{"**/node_modules/**"},
		})).
		WithEnvVariable("GOPROXY", "https://proxy.golang.org,direct").
		WithExec([]string{"sh", "-c", `find . -name go.sum -execdir go mod download \;`})

	return m.base().
		WithDirectory(goModCache, goModules.Directory(goModCache)).
		WithDirectory(storeDir, fetched.Directory(storeDir)).
		WithDirectory(cacheDir, fetched.Directory(cacheDir)).
		WithDirectory(cargoHome+"/registry", crates.Directory(cargoHome+"/registry")).
		WithDirectory(workdir, source).
		WithExec([]string{"pnpm", "install", "--frozen-lockfile", "--offline"}).
		WithEnvVariable("PATH", "${PATH}:"+workdir+"/leyman/main/node_modules/.bin:"+workdir+"/scripts/commands", dagger.ContainerWithEnvVariableOpts{Expand: true}).
		// One Nx task per CPU. More runs `verify` faster (6 was 14% ahead of Nx's default of 3), but on a cold run starves
		// tests past their timeouts
		WithEnvVariable("NX_PARALLEL", "4")
}
