// CI pipeline for the leyman monorepo.
//
// Nx decides what to build and test; this module only provides a clean, pinned environment to run it in.
//
// What a release decides (which packages to publish, in what order and under which dist-tag, what each publish reports,
// and a version PR's notes) is in the `release` module beside it (`dagger/release`), which knows nothing of Dagger and is
// tested. What is here needs the engine, and has no tests of its own, as those would test the Dagger SDK: every CI run
// exercises it. `verify` still formats, lints and compiles it.
package main

import (
	"context"
	"dagger/ci/internal/dagger"
	"errors"
	"fmt"
	"time"

	"github.com/JacobLey/leyman/dagger/release"
	"golang.org/x/sync/errgroup"
)

// Services and images outside CI's toolchain. The toolchain itself is the `ci` stage of `.devcontainer/Dockerfile`, so
// the devcontainer and CI take every tool version from one place. `check-parity` compares what is left here with the
// devcontainer's sidecars (see the devcontainer skill).
const (
	// Keep in sync with `playwright` in `pnpm-workspace.yaml`: a client connects only to a server of its own version.
	playwrightVersion = "1.66.0"
	// mcr.microsoft.com/playwright:v1.66.0-noble, with every browser and its system libraries, for tests to connect to.
	// Keep its version in sync with `playwrightVersion`.
	playwrightImage = "mcr.microsoft.com/playwright:v1.66.0-noble@sha256:34fd38488e4367bb217f88795119f8f07eb2822ee8684d7f24d3430945319bbe"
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
	// Where the Go images and the `ci` stage of `.devcontainer/Dockerfile` have Go, and the `ci` stage has Cargo.
	goRoot    = "/usr/local/go"
	cargoHome = "/usr/local/cargo"
	// Same as the devcontainer's. A fixed password: the service only lives as long as the test run.
	//nolint:gosec // Not a secret, as above
	databaseURL = "postgres://postgres:postgres@postgres:5432/postgres"
)

type Ci struct {
	// Repository source, filtered by .gitignore
	Source *dagger.Directory
	// The devcontainer's Dockerfile, whose `ci` stage is CI's toolchain
	Dockerfile *dagger.File
}

func New(
	// Repository root
	// +defaultPath="/"
	// Skip uploading the largest ignored paths; .gitignore is applied in full below
	// +ignore=["/.git", "/.claude-config", "**/node_modules", "/.pnpm-store", "/.nx/*", "!/.nx/installation", "/.coverage", "/.package-surface", "/target", "**/.terraform", "**/dist", "**/dist-test", "**/coverage"]
	source *dagger.Directory,
	// The devcontainer's Dockerfile, for its `ci` stage (CI's toolchain) and its `node` stage. Passed apart from the
	// source, which leaves `.devcontainer` out, so editing the rest of that directory never invalidates the cache.
	// +defaultPath="/.devcontainer/Dockerfile"
	dockerfile *dagger.File,
) *Ci {
	return &Ci{
		Dockerfile: dockerfile,
		Source: source.Filter(dagger.DirectoryFilterOpts{
			Gitignore: true,
			// Version controlled, but irrelevant to CI. Excluding them keeps unrelated edits from invalidating the cache.
			// The docs build skips its existence check for registry paths in these directories (`ciExcluded` in
			// `docs/.vitepress/config.ts`), and `docs/scripts/populate-docs.mjs` skips the generated files in them
			// (its own `ciExcluded`), which `Test` checks from its `generated` argument instead, so keep the lists and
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
		}),
	}
}

// Options for every exec: without access to the engine, which a container has unless told otherwise. What runs here
// includes code from the registry, and none of it needs to start containers or read this session.
func sealed() dagger.ContainerWithExecOpts {
	return dagger.ContainerWithExecOpts{DisableDaggerInDagger: true}
}

// CI's environment, to inspect it: the toolchain (the `ci` stage of `.devcontainer/Dockerfile`) with this pipeline's
// settings, before any source is added. For example `dagger api call toolchain terminal`, or
// `dagger api call toolchain with-exec --args=node,--version stdout`.
func (m *Ci) Toolchain() *dagger.Container {
	return m.base()
}

// Prove the fork manifest by using it: `leyman/main/scripts/audit-fork-manifest.mjs`, from the source `New` leaves
// the manifest's files out of. It resolves dependencies from the registry, and a passing run has nothing to do with this
// module's inputs, so every call runs it.
// +cache="never"
func (m *Ci) ForkManifestAudit(
	ctx context.Context,
	// Repository root
	// +defaultPath="/"
	// +ignore=["/.git", "/.claude-config", "**/node_modules", "/.pnpm-store", "/.nx/*", "!/.nx/installation", "/.coverage", "/.package-surface", "/target", "**/.terraform", "**/dist", "**/dist-test", "**/coverage"]
	source *dagger.Directory,
) error {
	_, err := m.base().
		// In a worktree, `.git` is a file that the ignore above doesn't reach, naming a directory that isn't here
		WithDirectory(workdir, source.Filter(dagger.DirectoryFilterOpts{Gitignore: true, Exclude: []string{".git"}})).
		WithExec([]string{"sh", "-c", "apt-get update && apt-get install --yes --no-install-recommends git"}, sealed()).
		// The script lists what Git would commit, which only needs the ignore rules, and records the commit it copied from
		WithExec([]string{"sh", "-c", "git init --quiet && git add --all && git -c user.name=audit -c user.email=audit@localhost commit --quiet --message snapshot"}, sealed()).
		WithEnvVariable("CACHE_BUSTER", time.Now().String()).
		WithExec([]string{"node", "leyman/main/scripts/audit-fork-manifest.mjs"}, sealed()).
		Sync(ctx)

	return err
}

// Prove the getting-started page by running it: `leyman/main/scripts/audit-starter.mjs`, which runs the page's commands
// in a new workspace with the published packages. Like `ForkManifestAudit`, it resolves from the registry, so every call
// runs it.
// +cache="never"
func (m *Ci) StarterAudit(
	ctx context.Context,
	// Repository root
	// +defaultPath="/"
	// +ignore=["/.git", "/.claude-config", "**/node_modules", "/.pnpm-store", "/.nx/*", "!/.nx/installation", "/.coverage", "/.package-surface", "/target", "**/.terraform", "**/dist", "**/dist-test", "**/coverage"]
	source *dagger.Directory,
) error {
	_, err := m.base().
		// Only the page and the script: the workspace it makes installs everything else from the registry
		WithFile(workdir+"/docs/src/framework/getting-started.md", source.File("docs/src/framework/getting-started.md")).
		WithFile(workdir+"/leyman/main/scripts/audit-starter.mjs", source.File("leyman/main/scripts/audit-starter.mjs")).
		// The page starts with `git init`
		WithExec([]string{"sh", "-c", "apt-get update && apt-get install --yes --no-install-recommends git"}, sealed()).
		WithEnvVariable("CACHE_BUSTER", time.Now().String()).
		WithExec([]string{"node", "leyman/main/scripts/audit-starter.mjs"}, sealed()).
		Sync(ctx)

	return err
}

// Run the tests: install, build, then every project's `test-ci` (lint, tests and coverage), and in parallel verify the
// generated files `New` leaves out of the source are up to date and the Nx commands the skills name exist. `verify`,
// which `test-ci` runs, checks the generated lifecycle config.
//
// What every change is held to. The slower checks that a release is safe run in `Floors`.
func (m *Ci) Test(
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
		_, err := withTestServices(built).
			WithExec([]string{"test-ci"}, sealed()).
			Sync(ctx)

		return err
	})
	group.Go(func() error {
		// `test-ci` runs it on the rest. With these files present, it checks them too (`CI` is set, so a file that
		// would change fails it). On the built workspace: it needs `populate-files`, `generated-signature` and Biome.
		// Then the Nx commands the skills name, which need the project graph: the rest of `check-skill-references` runs
		// before Dagger, from the checkout, as this source has no `.git`
		_, err := built.
			WithDirectory(workdir, generated).
			WithExec([]string{"node", "docs/scripts/populate-docs.mjs"}, sealed()).
			WithExec([]string{"node", "leyman/main/scripts/check-skill-references.mjs", "--only-nx-targets"}, sealed()).
			Sync(ctx)

		return err
	})

	return group.Wait()
}

// Check that what a release would publish works at the bottom of what it claims to support: install, build, then
// the published packages on their oldest Node.js and TypeScript and with their lowest dependency versions, and in
// parallel the released Go modules on their oldest Go.
//
// Slower than `Test` and never cached, so CI runs it after `Test` passes, on what has landed since its last run, and
// nothing is versioned or published from a commit it hasn't passed.
func (m *Ci) Floors(
	ctx context.Context,
	// Nx remote cache server to share task results with (e.g. `tcp://localhost:3000`, see `.devcontainer/nx-cache-server.mjs`).
	// Omitted, every task runs.
	// +optional
	nxCache *dagger.Service,
) error {
	built := m.built(nxCache)

	group, ctx := errgroup.WithContext(ctx)
	group.Go(func() error {
		// One after the other: `floor-types` runs a `tsc` per CPU for minutes, which slows tests beside it past their
		// timeouts. Everything but the code under test, Nx and pnpm included, stays on the toolchain's Node.js.
		_, err := withTestServices(withNodeFloors(built)).
			// Imports each published package's entry points on the exact oldest Node.js its `engines` allows
			WithExec([]string{"nx", "run", "@leyman/e2e-published-entrypoints:floor-test"}, sealed()).
			// Checks their declarations and type tests on the TypeScript floor (and the declarations on the newest)
			WithExec([]string{"nx", "run", "@leyman/e2e-published-entrypoints:floor-types"}, sealed()).
			// Runs each one's test suites on that oldest Node.js, without coverage
			WithExec([]string{"nx", "run", "@leyman/e2e-published-entrypoints:floor-suites"}, sealed()).
			// Runs them again with the lowest version of each third-party dependency and peer its ranges allow. It
			// reinstalls with overrides, from the registry, and restores the lockfile's install afterwards
			WithExec([]string{"nx", "run", "@leyman/e2e-published-entrypoints:lowest-suites"}, sealed()).
			Sync(ctx)

		return err
	})
	group.Go(func() error {
		// Tests each released Go module on the oldest Go its `go` directive allows. Everything else stays on the
		// toolchain's Go. Some modules' tests run against Valkey, as in `Test` (Postgres is already bound)
		_, err := withGoFloors(built).
			WithServiceBinding("valkey", valkeyService()).
			WithExec([]string{"sh", "-c", goFloorTest}, sealed()).
			Sync(ctx)

		return err
	})

	return group.Wait()
}

// Binds the services tests run against beyond Postgres, at the same hostnames as the devcontainer's sidecars.
func withTestServices(ctr *dagger.Container) *dagger.Container {
	return ctr.
		WithServiceBinding("valkey", valkeyService()).
		// Browser tests connect to it rather than launching their own, so `playwright-install` downloads none
		WithServiceBinding("playwright", playwrightService()).
		WithEnvVariable("PW_TEST_CONNECT_WS_ENDPOINT", "ws://playwright:3000/")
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
		WithExec([]string{"nx", "run", "@leyman/docs:build"}, sealed()).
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
		WithServiceBinding("cerbos", cerbosService(m.Source.Directory("e2e/lamassu-comparison/cerbos"))).
		WithEnvVariable("OPENFGA_URL", "http://openfga:8080").
		WithEnvVariable("OPENFGA_IMAGE", openfgaImage).
		WithEnvVariable("CERBOS_URL", "http://cerbos:3592").
		WithEnvVariable("CERBOS_IMAGE", cerbosImage).
		WithEnvVariable("COMPARISON_COMMIT", commit).
		WithExec([]string{
			"nx", "run-many", "-t", "comparison-report", "--parallel=1", "-p",
			"@leyman/e2e-genever-comparison", "@leyman/e2e-genever-go-comparison", "@leyman/e2e-xenever-comparison",
			"@leyman/e2e-lease-cache-comparison", "@leyman/e2e-juniper-comparison", "@leyman/e2e-lamassu-comparison",
		}, sealed())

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
		WithExec([]string{"nx", "run", "@leyman/nx-cache-worker:build"}, sealed()).
		WithWorkdir(workdir+"/infra/nx-cache/worker").
		WithSecretVariable("CLOUDFLARE_API_TOKEN", apiToken).
		WithEnvVariable("CLOUDFLARE_ACCOUNT_ID", accountID).
		WithEnvVariable("WRANGLER_SEND_METRICS", "false").
		WithExec([]string{"node_modules/.bin/wrangler", "deploy"}, sealed()).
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
		WithExec([]string{"sh", "-c", "apt-get update && apt-get install --yes --no-install-recommends git"}, sealed()).
		WithExec([]string{"git", "config", "--global", "--add", "safe.directory", workdir}, sealed()).
		WithDirectory(workdir+"/.git", tree.Directory(".git")).
		// `changeset version` fails without pending changesets, which leaves nothing to change (and no version PR)
		WithExec([]string{"sh", "-c", "if ls .changeset/*.md >/dev/null 2>&1; then changeset version; fi"}, sealed()).
		Directory(workdir).
		Filter(dagger.DirectoryFilterOpts{
			Gitignore: true,
			Exclude:   []string{".git", "**/node_modules"},
		})

	return versioned.Changes(source)
}

// Describe what `version` would release, as the body of a version PR: each public package's version bump,
// then the changelog section added for it.
func (m *Ci) VersionNotes(
	ctx context.Context,
	// Repository with full history, as for `version`
	// +defaultPath="/"
	repo *dagger.GitRepository,
) (string, error) {
	changes := m.Version(repo)

	return release.Notes(ctx, release.NPM(), release.Changeset{
		ModifiedPaths: changes.ModifiedPaths,
		Before: func(ctx context.Context, file string) (string, error) {
			return changes.Before().File(file).Contents(ctx)
		},
		After: func(ctx context.Context, file string) (string, error) {
			return changes.After().File(file).Contents(ctx)
		},
		ExistsAfter: func(ctx context.Context, file string) (bool, error) {
			return changes.After().Exists(ctx, file)
		},
	})
}

// Publish every public package whose current version is not yet on npm, from a fresh (uncached) build.
//
// Returns a line per package: `on npm <name>@<version>` when npm has the version already, `published <name>@<version>`,
// `already published <name>@<version>` when npm refuses the version because it already has it, or
// `failed <name>@<version>: <error>` for the first one npm rejects otherwise, after which nothing more is published. A
// failure is in the output, not an error, so the packages published before it are still listed (to be tagged); the
// caller must fail on a `failed` line.
//
// The registry's version documents lag behind a publish by minutes, so the check for what to publish can miss a
// version a run just before this one published. npm's refusal to publish over it is the authoritative answer: that
// version is done, and was published from the commit of another run, so it is reported apart from `published` and the
// packages after it still publish.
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
	npm := release.NPM()

	versions, err := packageVersions(ctx, npm, installed)
	if err != nil {
		return "", err
	}

	if len(versions.Unpublished) == 0 {
		// Only lists what npm has
		return release.Publish(ctx, npm, versions, nil, nil), nil
	}

	built := withPostgres(installed).WithExec(append(buildPackages(), "--skip-nx-cache"), sealed())

	// pnpm resolves `workspace:` and `catalog:` specifiers while packing. Each package gets its own directory, so
	// its tarball is known by package rather than by file name.
	packer := built
	for i, pkg := range versions.Unpublished {
		packer = packer.
			WithWorkdir(pkg.Path).
			WithExec([]string{"pnpm", "pack", "--pack-destination", tarballPath(i)}, sealed())
	}

	return publishTarballs(ctx, m.Dockerfile, npm, versions, packer.Directory(tarballDir), dryRun, githubEnv), nil
}

// Publishes the tarballs of the unpublished packages with npm, which handles trusted publishing (OIDC) with provenance, up to the first failure.
func publishTarballs(
	ctx context.Context,
	dockerfile *dagger.File,
	registry release.Registry,
	versions release.Versions,
	tarballs *dagger.Directory,
	dryRun bool,
	githubEnv *dagger.Secret,
) string {
	// The Node image of the toolchain, with npm
	publisher := dockerStage(dockerfile, "node").
		WithDirectory(tarballDir, tarballs)

	publishCmd := `npm publish "$1"/*.tgz --access public ${2:+--tag "$2"}`
	if dryRun {
		publishCmd += " --dry-run"
	}

	if githubEnv != nil {
		publisher = publisher.WithMountedSecret("/run/secrets/github-env", githubEnv)
		publishCmd = "set -a && . /run/secrets/github-env && set +a && " + publishCmd + " --provenance"
	}

	publish := func(ctx context.Context, i int, _ release.Package, distTag string) error {
		_, err := publisher.WithExec([]string{"bash", "-c", publishCmd, "bash", tarballPath(i), distTag}, sealed()).Sync(ctx)

		return err
	}

	return release.Publish(ctx, registry, versions, publish, execStderr)
}

// What a failed exec printed to its standard error, where npm says why it refused a publish.
func execStderr(err error) string {
	if execErr, ok := errors.AsType[*dagger.ExecError](err); ok {
		return execErr.Stderr
	}

	return ""
}

// Where `Publish` packs the i-th package.
func tarballPath(i int) string {
	return fmt.Sprintf("%s/%d", tarballDir, i)
}

// The workspace installed and built, all but the docs site, with Postgres bound, as `Test` and `Floors` start from.
func (m *Ci) built(nxCache *dagger.Service) *dagger.Container {
	// Pending changesets don't affect tests, so keep them from invalidating the cache
	ctr := withNxCache(m.installed(m.Source.WithoutDirectory(".changeset")), nxCache)

	// Some targets run against real services, at the same hostnames as the devcontainer's sidecars
	return withPostgres(ctr).WithExec(buildPackages(), sealed())
}

// The command that builds every project but the docs site. The site takes minutes, after everything else since it reads
// their builds, and nothing reads it but `Docs`, which builds it, and its own `verify`, which `Test` runs beside the
// other tests.
func buildPackages() []string {
	return []string{"nx", "run-many", "-t", "build", "--exclude", "@leyman/docs"}
}

// The public workspace packages at their current versions, by whether the registry has that version.
func packageVersions(ctx context.Context, registry release.Registry, ctr *dagger.Container) (release.Versions, error) {
	out, err := ctr.WithExec([]string{"pnpm", "ls", "--recursive", "--depth", "-1", "--json"}, sealed()).Stdout(ctx)
	if err != nil {
		return release.Versions{}, err
	}

	pkgs, err := release.ParsePackages(out)
	if err != nil {
		return release.Versions{}, err
	}

	return release.Compare(ctx, registry, pkgs, func(ctx context.Context, file string) (string, error) {
		return ctr.File(file).Contents(ctx)
	})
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
			DisableDaggerInDagger: true,
			Args:                  []string{"valkey-server", "--save", "", "--appendonly", "no"},
		})
}

// OpenFGA for lamassu's comparison report, with an in-memory datastore and the server's default limits, which the
// report describes (`ListObjects` returns at most 1,000 objects).
func openfgaService() *dagger.Service {
	return dag.Container().
		From(openfgaImage).
		WithExposedPort(8080).
		AsService(dagger.ContainerAsServiceOpts{
			DisableDaggerInDagger: true,
			UseEntrypoint:         true,
			Args:                  []string{"run", "--datastore-engine", "memory"},
		})
}

// Cerbos's PDP for lamassu's comparison report, loading the policies and schema in `e2e/lamassu-comparison/cerbos`
// before it serves, with schema enforcement set to reject, so a request whose attributes break the schema is denied.
func cerbosService(policies *dagger.Directory) *dagger.Service {
	return dag.Container().
		From(cerbosImage).
		WithDirectory("/policies", policies).
		WithExposedPort(3592).
		AsService(dagger.ContainerAsServiceOpts{
			DisableDaggerInDagger: true,
			UseEntrypoint:         true,
			Args: []string{
				"server",
				"--set=storage.driver=disk",
				"--set=storage.disk.directory=/policies",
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
			DisableDaggerInDagger: true,
			// The server exits once its stdin closes, and a service's is closed from the start, so it reads a FIFO that it
			// also holds open for writing, which never ends:
			// https://github.com/microsoft/playwright/blob/v1.66.0/packages/playwright-core/src/cli/driver.ts#L89-L90
			Args: []string{"sh", "-c", "mkfifo stdin && exec npx --yes playwright@" + playwrightVersion +
				" run-server --port 3000 --host 0.0.0.0 <> stdin"},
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
			DisableDaggerInDagger: true,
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

// A stage of the devcontainer's Dockerfile, built with nothing else in its context: the stages download what they need.
func dockerStage(dockerfile *dagger.File, target string) *dagger.Container {
	return dag.Directory().
		WithFile("Dockerfile", dockerfile).
		DockerBuild(dagger.DirectoryDockerBuildOpts{Target: target})
}

// The toolchain, with the settings that are this pipeline's rather than the toolchain's.
func (m *Ci) base() *dagger.Container {
	return dockerStage(m.Dockerfile, "ci").
		WithEnvVariable("CI", "1").
		// A test here takes several times what it does on a developer's machine, and by how much depends on what else
		// the runner is doing, so the timeout only catches a test that hangs. `this.timeout()` in a test still wins
		WithEnvVariable("MOCHA_TIMEOUT", "30000").
		// Crates come from `cargo fetch` alone, see `installed`
		WithEnvVariable("CARGO_NET_OFFLINE", "true").
		// Use the pinned toolchain, never one downloaded for a newer `go` directive in a go.mod
		WithEnvVariable("GOTOOLCHAIN", "local").
		WithEnvVariable("GOMODCACHE", goModCache).
		// Modules come from `go mod download` alone, see `installed`
		WithEnvVariable("GOPROXY", "off").
		WithEnvVariable("pnpm_config_store_dir", storeDir).
		WithEnvVariable("pnpm_config_cache_dir", cacheDir).
		WithWorkdir(workdir)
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
		WithExec([]string{"sh", "-c", `grep -oE 'resolution: \{directory: [^,]+' pnpm-lock.yaml | cut -d ' ' -f 3 | xargs -r mkdir -p`}, sealed()).
		WithExec([]string{"pnpm", "fetch"}, sealed())

	// As with pnpm, crates are fetched from the lockfile alone. Cargo also reads every manifest of the workspace, each of
	// which needs a library to be valid: empty files satisfy it, keeping this layer independent of the source.
	cargoFiles := source.Filter(dagger.DirectoryFilterOpts{
		Include: []string{"Cargo.lock", "**/Cargo.toml"},
	})
	crates := m.base().
		WithDirectory(workdir, cargoFiles).
		WithEnvVariable("CARGO_NET_OFFLINE", "false").
		WithExec([]string{"sh", "-c", `find . -mindepth 2 -name Cargo.toml -execdir sh -c 'mkdir -p src && touch src/lib.rs' \;`}, sealed()).
		WithExec([]string{"cargo", "fetch", "--locked"}, sealed())

	// And Go modules, for each module with a `go.sum` (the others download nothing). Every `go.mod` is kept, for the
	// `replace` directives that point at sibling modules.
	goModules := m.base().
		WithDirectory(workdir, source.Filter(dagger.DirectoryFilterOpts{
			Include: []string{"**/go.mod", "**/go.sum"},
			Exclude: []string{"**/node_modules/**"},
		})).
		WithEnvVariable("GOPROXY", "https://proxy.golang.org,direct").
		WithExec([]string{"sh", "-c", `find . -name go.sum -execdir go mod download \;`}, sealed())

	return m.base().
		WithDirectory(goModCache, goModules.Directory(goModCache)).
		WithDirectory(storeDir, fetched.Directory(storeDir)).
		WithDirectory(cacheDir, fetched.Directory(cacheDir)).
		WithDirectory(cargoHome+"/registry", crates.Directory(cargoHome+"/registry")).
		WithDirectory(workdir, source).
		WithExec([]string{"pnpm", "install", "--frozen-lockfile", "--offline"}, sealed()).
		WithEnvVariable("PATH", "${PATH}:"+workdir+"/leyman/main/node_modules/.bin:"+workdir+"/scripts/commands", dagger.ContainerWithEnvVariableOpts{Expand: true}).
		// One Nx task per CPU. More runs `verify` faster (6 was 14% ahead of Nx's default of 3), but on a cold run starves
		// tests past their timeouts
		WithEnvVariable("NX_PARALLEL", "4")
}
