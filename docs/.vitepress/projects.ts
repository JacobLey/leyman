/**
 * Every published package and demo, once. The nav, sidebars, home page, package list and
 * cross-links are all built from this, so adding a package or demo means adding an entry here
 * (plus its pages, unless a package's README is enough: see `readmeOnly`).
 *
 * Plain data, imported by both `config.ts` (Node) and the theme (browser). Facts read from disk,
 * such as npm names, are added by `config.ts`.
 */

/**
 * Where the site is published (GitHub Pages, under `base`).
 */
export const siteUrl = 'https://jacobley.github.io/leyman/';

/**
 * What the packages are for, in a sentence: the site's description, and the first line of
 * `/llms.txt`. The home page's frontmatter (`src/index.md`) repeats it, as it can't import this.
 */
export const tagline = 'Small libraries for the parts of a backend that are easy to get wrong.';

/**
 * A page of a package or demo, relative to its root (`''` is the overview), or a group of pages.
 */
export type Page =
    | { readonly text: string; readonly link: string }
    | { readonly text: string; readonly items: readonly Page[] };

export const categories = [
    'Schemas and types',
    'Dependency injection and scripts',
    'Testing',
    'Generated files and monorepo tooling',
    'APIs and security',
    'Data and caching',
    'Publishing and shared configs',
    'Utilities',
] as const;
export type Category = (typeof categories)[number];

export interface Package {
    /**
     * URL segment: pages live in `src/packages/<slug>/`.
     */
    readonly slug: string;
    readonly title: string;
    readonly category: Category;
    /**
     * One line, shown on cards and lists.
     */
    readonly pitch: string;
    /**
     * Repo paths of the npm packages these pages document (usually one). Each has a
     * `package.json` and a `CHANGELOG.md`.
     */
    readonly sources: readonly string[];
    /**
     * Globs of repo files, beyond each source's README, WHY file and public declarations, whose
     * change means the pages need reading again: a CLI's flags, another language's README, a
     * spec. `docs/scripts/docs-reviewed.mjs` hashes them, and fails when one matches nothing.
     */
    readonly surface?: readonly string[];
    /**
     * Slugs of related packages. Declared on one side, shown on both.
     */
    readonly related?: readonly string[];
    /**
     * `false` leaves the package out of the home page's category cards. It stays everywhere else:
     * the package list, the nav and sidebar, search and `/llms.txt`.
     */
    readonly onHomePage?: false;
    readonly pages: readonly Page[];
}

export interface Demo {
    /**
     * URL segment: pages live in `src/demos/<slug>/`.
     */
    readonly slug: string;
    readonly title: string;
    readonly pitch: string;
    /**
     * Repo path of the demo.
     */
    readonly source: string;
    /**
     * Repo paths (files or directories) of the working code worth jumping to: tests, setup, entry
     * points. The build fails if one doesn't exist.
     */
    readonly files: readonly { readonly label: string; readonly path: string }[];
    /**
     * Slugs of the packages it uses.
     */
    readonly uses: readonly string[];
    /**
     * Slugs of related demos. Declared on one side, shown on both.
     */
    readonly related?: readonly string[];
    /**
     * For a demo made of several packages, their READMEs, each a section of the page after the
     * demo's own README, under `title`. A demo's page is generated from its READMEs by
     * `docs/scripts/populate-docs.mjs`; an infrastructure entry's is written by hand, and has none.
     */
    readonly readmes?: readonly { readonly title: string; readonly path: string }[];
    readonly pages: readonly Page[];
}

/**
 * An infrastructure entry: a demo's shape, with pages written by hand.
 */
export interface Infrastructure extends Demo {
    /**
     * Globs of repo files, beyond the source's README, whose change means the pages need reading
     * again. See `surface` on `Package`.
     */
    readonly surface?: readonly string[];
}

/**
 * Links to GitHub and npm, worked out by `config.ts` from the registry and the files on disk, and
 * passed to the theme as `themeConfig.links`.
 */
export interface Links {
    readonly packages: Readonly<
        Record<
            string,
            readonly {
                readonly name: string;
                readonly npm: string;
                readonly source: string;
                readonly changelog: string;
            }[]
        >
    >;
    readonly demos: Readonly<Record<string, ShowcaseLinks>>;
    readonly infrastructure: Readonly<Record<string, ShowcaseLinks>>;
}

/**
 * GitHub links of a demo or an infrastructure entry: its source, and its `files`.
 */
export interface ShowcaseLinks {
    readonly source: string;
    readonly files: readonly { readonly label: string; readonly url: string }[];
}

export const packages: readonly Package[] = [
    {
        slug: 'juniper',
        title: 'Juniper',
        category: 'Schemas and types',
        pitch: "A JSON Schema builder for TypeScript that infers each schema's type and catches schema mistakes at compile time, with JSON Schema 2020-12 and OpenAPI 3.0 output.",
        sources: ['apps/juniper'],
        related: ['juniper-validator', 'genever'],
        pages: [
            { text: 'Overview', link: '' },
            { text: 'Getting started', link: 'getting-started' },
            {
                text: 'Guides',
                items: [
                    { text: 'Reusing schemas', link: 'guides/reusing-schemas' },
                    { text: 'Deriving object schemas', link: 'guides/deriving-object-schemas' },
                    { text: 'OpenAPI', link: 'guides/openapi' },
                    { text: 'Importing schemas', link: 'guides/importing-schemas' },
                    { text: 'Recipes', link: 'guides/recipes' },
                    { text: 'ESLint', link: 'guides/eslint' },
                ],
            },
            {
                text: 'Reference',
                items: [
                    { text: 'Schemas', link: 'reference/schemas' },
                    { text: 'API', link: 'reference/api' },
                ],
            },
            { text: 'Why Juniper', link: 'why' },
            { text: 'Comparison', link: 'comparison' },
        ],
    },
    {
        slug: 'juniper-validator',
        title: 'Juniper Validator',
        category: 'Schemas and types',
        pitch: 'Standard Schema compliant validators for Juniper schemas, with type guards and assertions.',
        sources: ['apps/juniper-validator'],
        pages: [
            { text: 'Overview', link: '' },
            { text: 'Getting started', link: 'getting-started' },
            {
                text: 'Guides',
                items: [
                    { text: 'Standard Schema', link: 'guides/standard-schema' },
                    { text: 'Pre-built validators', link: 'guides/pre-built-validators' },
                ],
            },
            { text: 'Reference', items: [{ text: 'API', link: 'reference/api' }] },
        ],
    },
    {
        slug: 'juniper-arbitrary',
        title: 'Juniper Arbitrary',
        category: 'Schemas and types',
        pitch: 'fast-check arbitraries from Juniper schemas, for property-based tests with typed values that always validate.',
        sources: ['apps/juniper-arbitrary'],
        related: ['juniper', 'juniper-validator'],
        pages: [
            { text: 'Overview', link: '' },
            { text: 'Getting started', link: 'getting-started' },
            {
                text: 'Guides',
                items: [
                    { text: 'How values are generated', link: 'guides/how-values-are-generated' },
                ],
            },
            { text: 'Reference', items: [{ text: 'API', link: 'reference/api' }] },
        ],
    },
    {
        slug: 'genever',
        title: 'genever',
        category: 'Schemas and types',
        pitch: 'Generate TypeScript types from JSON Schema files and OpenAPI documents, with strict schema checks and the same types Juniper infers.',
        sources: ['apps/genever/ts'],
        surface: ['apps/genever/ts/src/cli.ts', 'apps/genever/go/README.md'],
        related: ['populate-files', 'generated-signature'],
        pages: [
            { text: 'Overview', link: '' },
            { text: 'Getting started', link: 'getting-started' },
            {
                text: 'Guides',
                items: [
                    { text: 'Strict mode', link: 'guides/strict-mode' },
                    { text: 'OpenAPI documents', link: 'guides/openapi' },
                    { text: 'References to other files', link: 'guides/references' },
                    { text: 'Juniper round trip', link: 'guides/juniper-round-trip' },
                    { text: 'Go', link: 'guides/go' },
                ],
            },
            {
                text: 'Reference',
                items: [
                    { text: 'Type mapping', link: 'reference/types' },
                    { text: 'API and CLI', link: 'reference/api' },
                ],
            },
            { text: 'Why genever', link: 'why' },
            { text: 'Comparison', link: 'comparison' },
            { text: 'Go comparison', link: 'go-comparison' },
        ],
    },
    {
        slug: 'xenever',
        title: 'xenever',
        category: 'Schemas and types',
        pitch: 'Parse XML into typed objects, validated against a schema written in TypeScript or generated from an XSD.',
        sources: ['apps/xenever'],
        surface: ['apps/xenever/src/cli.ts'],
        related: ['genever', 'generated-signature'],
        pages: [
            { text: 'Overview', link: '' },
            { text: 'Getting started', link: 'getting-started' },
            { text: 'Reference', items: [{ text: 'API and CLI', link: 'reference/api' }] },
            { text: 'Comparison', link: 'comparison' },
        ],
    },
    {
        slug: 'haywire',
        title: 'Haywire',
        category: 'Dependency injection and scripts',
        pitch: 'Dependency injection for TypeScript that checks the wiring at compile time, without decorators or reflect-metadata.',
        sources: ['tools/haywire'],
        related: ['haywire-launcher'],
        pages: [
            { text: 'Overview', link: '' },
            { text: 'Getting started', link: 'getting-started' },
            {
                text: 'Guides',
                items: [
                    { text: 'Scopes', link: 'guides/scopes' },
                    { text: 'Suppliers', link: 'guides/suppliers' },
                    { text: 'Circular dependencies', link: 'guides/circular-dependencies' },
                    { text: 'Lists', link: 'guides/lists' },
                    { text: 'Runtime values', link: 'guides/runtime-values' },
                    { text: 'Disposal', link: 'guides/disposal' },
                    { text: 'Testing', link: 'guides/testing' },
                    { text: 'Debugging', link: 'guides/debugging' },
                    { text: 'Web frameworks', link: 'guides/frameworks' },
                    { text: 'Migrating', link: 'guides/migrating' },
                ],
            },
            { text: 'Reference', items: [{ text: 'API', link: 'reference/api' }] },
            { text: 'Upgrading to 2.0', link: 'upgrading' },
            { text: 'Why Haywire', link: 'why' },
        ],
    },
    {
        slug: 'haywire-launcher',
        title: 'haywire-launcher',
        category: 'Dependency injection and scripts',
        pitch: 'Run a Haywire-built entry script in one line, building the container only when the script runs.',
        sources: ['tools/haywire-launcher'],
        related: ['entry-script'],
        pages: [
            { text: 'Overview', link: '' },
            { text: 'Getting started', link: 'getting-started' },
            { text: 'Reference', items: [{ text: 'API', link: 'reference/api' }] },
        ],
    },
    {
        slug: 'entry-script',
        title: 'entry-script',
        category: 'Dependency injection and scripts',
        pitch: 'Node.js scripts whose main() only runs when they are the entry point, so tests can import them without side effects.',
        sources: ['tools/entry-script'],
        pages: [
            { text: 'Overview', link: '' },
            { text: 'Getting started', link: 'getting-started' },
            { text: 'Reference', items: [{ text: 'API', link: 'reference/api' }] },
        ],
    },
    {
        slug: 'aws-emulator-launch',
        title: 'aws-emulator-launch',
        category: 'Testing',
        pitch: 'Starts AWS Emulator for tests, on a free port, and returns its endpoint, credentials and certificate authority, in TypeScript and Go.',
        sources: ['tools/aws-emulator-launch/ts'],
        surface: ['tools/aws-emulator-launch/go/README.md'],
        related: ['idempotency-keys'],
        pages: [
            { text: 'Overview', link: '' },
            { text: 'Getting started', link: 'getting-started' },
            { text: 'Guides', items: [{ text: 'Go', link: 'guides/go' }] },
            { text: 'Reference', items: [{ text: 'API', link: 'reference/api' }] },
        ],
    },
    {
        slug: 'mocha-chain',
        title: 'mocha-chain',
        category: 'Testing',
        pitch: 'Chain Mocha hooks so each passes typed context to the next, instead of sharing nullable variables between hooks and tests.',
        sources: ['tools/test-chain/mocha-chain'],
        related: ['vitest-chain'],
        pages: [
            { text: 'Overview', link: '' },
            { text: 'Getting started', link: 'getting-started' },
            { text: 'Guides', items: [{ text: 'Chaining hooks', link: 'guides/chaining' }] },
            { text: 'Reference', items: [{ text: 'API', link: 'reference/api' }] },
            { text: 'Why mocha-chain', link: 'why' },
        ],
    },
    {
        slug: 'vitest-chain',
        title: 'vitest-chain',
        category: 'Testing',
        pitch: 'The same hook chaining for Vitest, with typed context alongside Vitest’s own test context.',
        sources: ['tools/test-chain/vitest-chain'],
        pages: [
            { text: 'Overview', link: '' },
            { text: 'Getting started', link: 'getting-started' },
            { text: 'Reference', items: [{ text: 'API', link: 'reference/api' }] },
        ],
    },
    {
        slug: 'pg-dolly',
        title: 'pg-dolly',
        category: 'Testing',
        pitch: 'A fresh Postgres database for every test, cloned from a template built once from your schema’s SQL, safe next to dev data and across parallel runs.',
        sources: ['tools/pg-dolly'],
        related: ['pg-dolly-schema', 'mocha-chain', 'vitest-chain'],
        pages: [
            { text: 'Overview', link: '' },
            { text: 'Getting started', link: 'getting-started' },
            {
                text: 'Guides',
                items: [
                    { text: 'Test runners', link: 'guides/test-runners' },
                    { text: 'The schema', link: 'guides/schema' },
                    { text: 'Deterministic tests', link: 'guides/deterministic-tests' },
                    { text: 'How it works', link: 'guides/how-it-works' },
                ],
            },
            { text: 'Reference', items: [{ text: 'API', link: 'reference/api' }] },
            { text: 'Why pg-dolly', link: 'why' },
        ],
    },
    {
        slug: 'pg-dolly-schema',
        title: 'pg-dolly-schema',
        category: 'Testing',
        pitch: 'Keep a schema.sql of what your Postgres migrations build, for any migration tool, and fail CI when it’s stale.',
        sources: ['apps/pg-dolly-schema'],
        surface: ['apps/pg-dolly-schema/src/cli.ts'],
        related: ['populate-files'],
        pages: [
            { text: 'Overview', link: '' },
            { text: 'Getting started', link: 'getting-started' },
            { text: 'Reference', items: [{ text: 'API and CLI', link: 'reference/api' }] },
        ],
    },
    {
        slug: 'nx-lifecycle',
        title: 'nx-lifecycle',
        category: 'Generated files and monorepo tooling',
        pitch: 'Nx plugin that derives every dependsOn from declared lifecycle stages (build, test, …) and the targets bound to them.',
        sources: ['apps/nx-lifecycle'],
        surface: [
            'apps/nx-lifecycle/src/commands/*-command.ts',
            'apps/nx-lifecycle/out/schema.json',
            'apps/nx-lifecycle/out/nx-executor/schema.json',
        ],
        related: ['populate-files'],
        pages: [
            { text: 'Overview', link: '' },
            { text: 'Getting started', link: 'getting-started' },
            {
                text: 'Guides',
                items: [
                    { text: 'Stages and hooks', link: 'guides/stages-and-hooks' },
                    { text: 'Overriding inferred targets', link: 'guides/overriding-targets' },
                    { text: 'Executor', link: 'guides/executor' },
                ],
            },
            {
                text: 'Reference',
                items: [
                    { text: 'Configuration', link: 'reference/configuration' },
                    { text: 'CLI', link: 'reference/cli' },
                ],
            },
            { text: 'Why nx-lifecycle', link: 'why' },
        ],
    },
    {
        slug: 'turbo-lifecycle',
        title: 'turbo-lifecycle',
        category: 'Generated files and monorepo tooling',
        pitch: 'Derives every dependsOn in a Turborepo turbo.json from declared lifecycle stages (build, test, …) and the tasks bound to them.',
        sources: ['apps/turbo-lifecycle'],
        surface: [
            'apps/turbo-lifecycle/src/cli.ts',
            'apps/turbo-lifecycle/src/commands/*-command.ts',
            'apps/turbo-lifecycle/out/schema.json',
        ],
        related: ['nx-lifecycle'],
        pages: [
            { text: 'Overview', link: '' },
            { text: 'Getting started', link: 'getting-started' },
            {
                text: 'Guides',
                items: [
                    { text: 'How turbo.json is written', link: 'guides/turbo-json' },
                    { text: 'Caching', link: 'guides/caching' },
                ],
            },
            {
                text: 'Reference',
                items: [
                    { text: 'Configuration', link: 'reference/configuration' },
                    { text: 'CLI', link: 'reference/cli' },
                ],
            },
        ],
    },
    {
        slug: 'barrelify',
        title: 'Barrelify',
        category: 'Generated files and monorepo tooling',
        pitch: 'Writes TypeScript barrel files (an index.ts that re-exports its directory) with import extensions that resolve under Node ESM, and checks in CI that they are up to date.',
        sources: ['apps/barrelify'],
        surface: ['apps/barrelify/src/cli.ts'],
        related: ['populate-files'],
        pages: [
            { text: 'Overview', link: '' },
            { text: 'Getting started', link: 'getting-started' },
            { text: 'Guides', items: [{ text: 'Module systems', link: 'guides/module-systems' }] },
            { text: 'Reference', items: [{ text: 'API and CLI', link: 'reference/api' }] },
        ],
    },
    {
        slug: 'populate-files',
        title: 'populate-files',
        category: 'Generated files and monorepo tooling',
        pitch: 'Write generated files from code, and fail CI when they are out of date or were edited by hand, with editable manual sections.',
        sources: ['apps/populate-files/ts', 'apps/populate-files/load-populate-files'],
        surface: [
            'apps/populate-files/load-populate-files/src/cli.ts',
            'apps/populate-files/go/README.md',
        ],
        related: ['generated-signature'],
        pages: [
            { text: 'Overview', link: '' },
            { text: 'Getting started', link: 'getting-started' },
            {
                text: 'Guides',
                items: [
                    { text: 'Config modules and the CLI', link: 'guides/config-modules' },
                    { text: 'Signed files', link: 'guides/signed-files' },
                    { text: 'Manifest', link: 'guides/manifest' },
                    { text: 'Go', link: 'guides/go' },
                ],
            },
            {
                text: 'Reference',
                items: [
                    { text: 'API', link: 'reference/api' },
                    { text: 'CLI', link: 'reference/cli' },
                ],
            },
        ],
    },
    {
        slug: 'generated-signature',
        title: 'generated-signature',
        category: 'Generated files and monorepo tooling',
        pitch: 'Sign generated files so hand edits are detected by an ESLint rule or a single function call, while manual sections stay editable.',
        sources: ['tools/generated-signature/ts'],
        surface: ['tools/generated-signature/go/README.md'],
        pages: [
            { text: 'Overview', link: '' },
            { text: 'Getting started', link: 'getting-started' },
            {
                text: 'Guides',
                items: [
                    { text: 'ESLint', link: 'guides/eslint' },
                    { text: 'Go', link: 'guides/go' },
                ],
            },
            {
                text: 'Reference',
                items: [
                    { text: 'File format', link: 'reference/format' },
                    { text: 'API', link: 'reference/api' },
                ],
            },
        ],
    },
    {
        slug: 'lease-cache',
        title: 'lease-cache',
        category: 'Data and caching',
        pitch: 'A read-through cache for Valkey or Redis that shares one load per key across all your servers, and handles invalidating a key while it loads.',
        sources: ['tools/lease-cache'],
        pages: [
            { text: 'Overview', link: '' },
            { text: 'Getting started', link: 'getting-started' },
            {
                text: 'Guides',
                items: [
                    { text: 'Clients', link: 'guides/clients' },
                    { text: 'Invalidation', link: 'guides/invalidation' },
                ],
            },
            { text: 'Reference', items: [{ text: 'API', link: 'reference/api' }] },
            { text: 'Why lease-cache', link: 'why' },
            { text: 'Comparison', link: 'comparison' },
        ],
    },
    {
        slug: 'idempotency-keys',
        title: 'idempotency-keys',
        category: 'APIs and security',
        pitch: 'Server-side support for the Idempotency-Key header, so clients can safely retry a POST. Works across instances on a shared store, with Postgres, DynamoDB and Valkey built in, in TypeScript and Go.',
        sources: ['tools/idempotency-keys/ts'],
        surface: ['tools/idempotency-keys/SPEC.md', 'tools/idempotency-keys/go/README.md'],
        related: ['lease-cache'],
        pages: [
            { text: 'Overview', link: '' },
            { text: 'Getting started', link: 'getting-started' },
            {
                text: 'Guides',
                items: [
                    { text: 'Stores', link: 'guides/stores' },
                    { text: 'Writing a store', link: 'guides/writing-a-store' },
                    { text: 'Notifiers', link: 'guides/notifiers' },
                    { text: 'Which responses are stored', link: 'guides/responses' },
                    { text: 'Keys, scope and operation', link: 'guides/identity' },
                    { text: 'Other frameworks', link: 'guides/other-frameworks' },
                    { text: 'Go', link: 'guides/go' },
                ],
            },
            {
                text: 'Reference',
                items: [
                    { text: 'API', link: 'reference/api' },
                    { text: 'Specification', link: 'reference/specification' },
                ],
            },
        ],
    },
    {
        slug: 'constant-consistent-hash',
        title: 'constant-consistent-hash',
        category: 'Data and caching',
        pitch: 'Stateless consistent hashing in constant time with no loops, which only moves keys into a newly added bucket. Specified so any language can return the same buckets.',
        sources: ['tools/constant-consistent-hash/ts'],
        surface: [
            'tools/constant-consistent-hash/ts/SPEC.md',
            'tools/constant-consistent-hash/go/README.md',
            'tools/constant-consistent-hash/rust/README.md',
            'tools/constant-consistent-hash/wasm/README.md',
            'tools/constant-consistent-hash/test-vectors/README.md',
        ],
        pages: [
            { text: 'Overview', link: '' },
            { text: 'Getting started', link: 'getting-started' },
            {
                text: 'Guides',
                items: [{ text: 'Other languages', link: 'guides/other-languages' }],
            },
            {
                text: 'Reference',
                items: [
                    { text: 'API', link: 'reference/api' },
                    { text: 'Specification', link: 'reference/specification' },
                ],
            },
            { text: 'Why constant-consistent-hash', link: 'why' },
        ],
    },
    {
        slug: 'weighted-rendezvous-hash',
        title: 'weighted-rendezvous-hash',
        category: 'Data and caching',
        pitch: 'Weighted rendezvous hashing, where nodes can be added, removed or resized anywhere and each gets a share of keys in proportion to its size.',
        sources: ['tools/constant-consistent-hash/weighted-rendezvous-hash'],
        related: ['constant-consistent-hash'],
        pages: [
            { text: 'Overview', link: '' },
            { text: 'Getting started', link: 'getting-started' },
            { text: 'Reference', items: [{ text: 'API', link: 'reference/api' }] },
        ],
    },
    {
        slug: 'normalized-react-query',
        title: 'normalized-react-query',
        category: 'Data and caching',
        pitch: 'Type-safe TanStack Query definitions that pair each key with its fetcher, and link related queries so they load together, including for server rendering.',
        sources: ['tools/normalized-react-query'],
        onHomePage: false,
        pages: [
            { text: 'Overview', link: '' },
            { text: 'Getting started', link: 'getting-started' },
            {
                text: 'Guides',
                items: [
                    { text: 'Linked queries', link: 'guides/linked-queries' },
                    { text: 'Infinite queries', link: 'guides/infinite-queries' },
                    { text: 'Server rendering', link: 'guides/server-rendering' },
                ],
            },
            { text: 'Reference', items: [{ text: 'API', link: 'reference/api' }] },
            { text: 'Why normalized-react-query', link: 'why' },
        ],
    },
    {
        slug: 'lamassu',
        title: 'lamassu',
        category: 'APIs and security',
        pitch: 'An authorization gate that checks every row before your app sees it, with rules written as data, facts loaded in batches, and a Postgres filter derived from the same rules.',
        sources: ['tools/lamassu/ts'],
        surface: ['tools/lamassu/ts/SPEC.md', 'tools/lamassu/go/README.md'],
        related: ['pg-dolly'],
        pages: [
            { text: 'Overview', link: '' },
            { text: 'Getting started', link: 'getting-started' },
            {
                text: 'Guides',
                items: [
                    { text: 'Writing policies', link: 'guides/policies' },
                    { text: 'Gating reads', link: 'guides/reads' },
                    { text: 'Principals and services', link: 'guides/principals' },
                    { text: 'Scopes and Postgres', link: 'guides/scopes' },
                    { text: 'Pages and counts', link: 'guides/pages' },
                    { text: 'Writes and appliers', link: 'guides/writes' },
                    { text: 'Explain and audit', link: 'guides/explain-and-audit' },
                    { text: 'Testing policies', link: 'guides/testing' },
                    { text: 'Go', link: 'guides/go' },
                ],
            },
            {
                text: 'Recipes',
                items: [
                    { text: 'Prisma', link: 'guides/prisma' },
                    { text: 'Links and anonymous callers', link: 'guides/links' },
                    { text: 'Group shares', link: 'guides/group-shares' },
                    { text: 'Search copies', link: 'guides/search' },
                    { text: 'Aggregates beyond a count', link: 'guides/aggregates' },
                    { text: 'Why a write was allowed', link: 'guides/why-a-write-was-allowed' },
                ],
            },
            {
                text: 'Reference',
                items: [
                    { text: 'Policy language', link: 'reference/policy-language' },
                    { text: 'Gate API', link: 'reference/gate' },
                    { text: 'Errors', link: 'reference/errors' },
                    { text: 'Postgres translator', link: 'reference/postgres' },
                ],
            },
            { text: 'Why lamassu', link: 'why' },
            { text: 'Comparison', link: 'comparison' },
        ],
    },
    {
        slug: 'unknown-error',
        title: 'unknown-error',
        category: 'Utilities',
        pitch: 'Turn any caught unknown into a real Error without throwing, even for hostile values, other realms and deep or circular cause chains.',
        sources: ['tools/unknown-error'],
        pages: [
            { text: 'Overview', link: '' },
            { text: 'Getting started', link: 'getting-started' },
            {
                text: 'Guides',
                items: [
                    { text: 'Converting caught values', link: 'guides/converting' },
                    { text: 'Cause chains', link: 'guides/cause-chains' },
                ],
            },
            { text: 'Reference', items: [{ text: 'API', link: 'reference/api' }] },
            { text: 'Why unknown-error', link: 'why' },
        ],
    },
];

/**
 * The packages the home page introduces first, each with what it does for you in one line.
 */
export const featured: readonly { readonly slug: string; readonly line: string }[] = [
    {
        slug: 'juniper',
        line: 'Write a JSON Schema in TypeScript and get its type, checked at compile time.',
    },
    { slug: 'pg-dolly', line: 'A fresh Postgres database for every test.' },
    {
        slug: 'idempotency-keys',
        line: 'Let clients retry a POST without doing the work twice.',
    },
    {
        slug: 'lease-cache',
        line: 'One database query for a missing key, however many servers ask.',
    },
    {
        slug: 'lamassu',
        line: 'Check every row against your permission rules before your app sees it.',
    },
    {
        slug: 'haywire',
        line: 'Dependency injection that fails to compile when something is missing.',
    },
];

/**
 * Every published package without pages here, for which its README is enough, by its category on
 * the package list. `docs/scripts/populate-docs.mjs` writes `readme-packages.ts` from it and each
 * `package.json`, and fails when a published package is in neither this list nor `packages`.
 */
export const readmeOnly: readonly {
    readonly source: string;
    readonly category: Category;
    /**
     * As a package's `onHomePage`.
     */
    readonly onHomePage?: false;
}[] = [
    { source: 'leyman/expect', category: 'Testing', onHomePage: false },
    { source: 'tools/test-chain/test-chain-core', category: 'Testing', onHomePage: false },
    { source: 'tools/format-file', category: 'Generated files and monorepo tooling' },
    {
        source: 'tools/lifecycle-planner',
        category: 'Generated files and monorepo tooling',
        onHomePage: false,
    },
    { source: 'tools/iso-crypto', category: 'APIs and security' },
    { source: 'leyman/framework', category: 'Publishing and shared configs' },
    { source: 'apps/check-package', category: 'Publishing and shared configs' },
    { source: 'leyman/configs', category: 'Publishing and shared configs' },
    { source: 'leyman/eslint-config', category: 'Publishing and shared configs' },
    { source: 'leyman/nx-plugin', category: 'Publishing and shared configs' },
    { source: 'tools/default-import', category: 'Utilities' },
    { source: 'tools/enum-to-array', category: 'Utilities', onHomePage: false },
    { source: 'tools/find-import', category: 'Utilities', onHomePage: false },
    { source: 'tools/parse-cwd', category: 'Utilities', onHomePage: false },
    { source: 'tools/punycode-esm', category: 'Utilities' },
    { source: 'tools/static-emitter', category: 'Utilities', onHomePage: false },
];

export const demos: readonly Demo[] = [
    {
        slug: 'blake3-wasm',
        title: 'BLAKE3 through WASM',
        pitch: 'BLAKE3 from Rust through WASM with SIMD, on Node.js and in browsers, blocking or in a worker, measured against the fastest JavaScript to find where WASM pays off.',
        source: 'demos/blake3-wasm',
        files: [
            { label: 'The crate', path: 'demos/blake3-wasm/rust/src/lib.rs' },
            { label: 'Loading in a browser', path: 'demos/blake3-wasm/typescript/src/browser.ts' },
            {
                label: 'The worker',
                path: 'demos/blake3-wasm/typescript/src/lib/hash-worker.ts',
            },
            {
                label: 'JavaScript baseline',
                path: 'demos/blake3-wasm/typescript/test/bench/tight-blake3.ts',
            },
            {
                label: 'Browser tests',
                path: 'demos/blake3-wasm/typescript/test/integration/browser.spec.ts',
            },
        ],
        uses: [],
        pages: [{ text: 'Overview', link: '' }],
    },
    {
        slug: 'blake3-go',
        title: 'BLAKE3 from Go through WASM',
        pitch: 'The same Rust crate called from Go without cgo, built to bare WASM behind a C ABI, run by wazero, and measured against BLAKE3 in Go and native Rust to find where it pays off.',
        source: 'demos/blake3-go',
        files: [
            { label: 'The C ABI', path: 'demos/blake3-go/rust/src/ffi.rs' },
            { label: 'Embedding the WASM', path: 'demos/blake3-go/rust/wasm.go' },
            { label: 'Calling it from Go', path: 'demos/blake3-go/go/blake3.go' },
            { label: 'The bench', path: 'demos/blake3-go/go/bench_test.go' },
        ],
        uses: [],
        related: ['blake3-wasm'],
        pages: [{ text: 'Overview', link: '' }],
    },
    {
        slug: 'read-through-cache',
        title: 'Read-through cache',
        pitch: 'A read-through cache built from BentoCache and lease-cache on Valkey, with a memory tier kept in sync, stale-while-revalidate, one load per key across instances, and sharding over several nodes with weighted rendezvous hashing.',
        source: 'demos/read-through-cache',
        files: [
            {
                label: 'Options and composition',
                path: 'demos/read-through-cache/src/lib/create.ts',
            },
            { label: 'Shared tier', path: 'demos/read-through-cache/src/lib/shared-tier.ts' },
            {
                label: 'Integration tests',
                path: 'demos/read-through-cache/test/integration/read-through-cache.spec.ts',
            },
            { label: 'Valkey sidecar', path: '.devcontainer/docker-compose.yml' },
            { label: 'Valkey in CI', path: 'dagger/main.go' },
        ],
        uses: ['lease-cache', 'weighted-rendezvous-hash', 'haywire', 'mocha-chain'],
        pages: [{ text: 'Overview', link: '' }],
    },
    {
        slug: 'sqs-job-queue',
        title: 'SQS job queue',
        pitch: 'A job queue on SQS, with retries by visibility timeout and a heartbeat for long jobs, a dead-letter queue and redrive, FIFO order per group, and duplicate deliveries skipped through idempotency-keys on DynamoDB.',
        source: 'demos/sqs-job-queue',
        files: [
            { label: 'Worker', path: 'demos/sqs-job-queue/src/lib/worker.ts' },
            { label: 'Batched sends', path: 'demos/sqs-job-queue/src/lib/send.ts' },
            { label: 'Redrive', path: 'demos/sqs-job-queue/src/lib/redrive.ts' },
            {
                label: 'Worker integration tests',
                path: 'demos/sqs-job-queue/test/integration/worker.spec.ts',
            },
            { label: 'AWS Emulator helper', path: 'demos/sqs-job-queue/test/helpers/aws.ts' },
        ],
        uses: ['idempotency-keys', 'aws-emulator-launch', 'mocha-chain'],
        pages: [{ text: 'Overview', link: '' }],
    },
    {
        slug: 'webhook-receiver',
        title: 'Webhook receiver',
        pitch: 'A Standard Webhooks receiver that checks signatures in constant time, refuses replays by a timestamp window, drops duplicate deliveries through idempotency-keys on DynamoDB, and answers a fast 202 with the work sent to SQS.',
        source: 'demos/webhook-receiver',
        files: [
            { label: 'Signatures', path: 'demos/webhook-receiver/src/lib/signature.ts' },
            { label: 'Receiver', path: 'demos/webhook-receiver/src/lib/receiver.ts' },
            {
                label: 'Integration tests',
                path: 'demos/webhook-receiver/test/integration/receiver.spec.ts',
            },
            { label: 'AWS Emulator helper', path: 'demos/webhook-receiver/test/helpers/aws.ts' },
        ],
        uses: ['idempotency-keys', 'aws-emulator-launch', 'mocha-chain'],
        related: ['sqs-job-queue'],
        pages: [{ text: 'Overview', link: '' }],
    },
    {
        slug: 'outbox-relay',
        title: 'Outbox relay',
        pitch: 'A transactional outbox on Postgres, relayed to EventBridge by a relay that claims rows with a lease, retries only what EventBridge says is worth retrying, and wakes on NOTIFY.',
        source: 'demos/outbox-relay',
        files: [
            { label: 'Outbox table', path: 'demos/outbox-relay/schema.sql' },
            { label: 'Writing to the outbox', path: 'demos/outbox-relay/src/lib/outbox.ts' },
            { label: 'Claiming with a lease', path: 'demos/outbox-relay/src/lib/claim.ts' },
            { label: 'Relay', path: 'demos/outbox-relay/src/lib/relay.ts' },
            {
                label: 'Integration tests',
                path: 'demos/outbox-relay/test/integration/relay-once.spec.ts',
            },
            { label: 'AWS Emulator helper', path: 'demos/outbox-relay/test/helpers/aws.ts' },
        ],
        uses: ['pg-dolly', 'aws-emulator-launch', 'mocha-chain'],
        pages: [{ text: 'Overview', link: '' }],
    },
    {
        slug: 'openapi',
        title: 'OpenAPI',
        pitch: 'A small notes API built properly from the spec down to the database, with an OpenAPI 3.1 document written with Juniper, genever types for a typed client and a Hono server that validates every request and response, Drizzle on Postgres with a database per test, and a Go client and server from the same document, each tested against the other.',
        source: 'demos/openapi',
        files: [
            { label: 'The spec', path: 'demos/openapi/spec/src/spec.ts' },
            { label: 'openapi.json', path: 'demos/openapi/spec/out/openapi.json' },
            { label: 'notes.openapi.yaml', path: 'demos/openapi/spec/out/notes.openapi.yaml' },
            { label: 'Content mapper config', path: 'demos/openapi/client/tsconfig.json' },
            { label: 'Migrations', path: 'demos/openapi/database/migrations' },
            { label: 'schema.sql', path: 'demos/openapi/database/schema.sql' },
            { label: 'Server composition', path: 'demos/openapi/server/src/lib/module.ts' },
            { label: 'Typed client', path: 'demos/openapi/client/src/lib/client.ts' },
            { label: 'Go types, from genever-go', path: 'demos/openapi/go/notes/notes.go' },
            { label: 'Go server', path: 'demos/openapi/go/server/server.go' },
            { label: 'Go client', path: 'demos/openapi/go/client/client.go' },
            {
                label: 'Server integration tests',
                path: 'demos/openapi/server/test/integration/notes.spec.ts',
            },
            { label: 'Postgres sidecar', path: '.devcontainer/docker-compose.yml' },
            { label: 'Postgres in CI', path: 'dagger/main.go' },
        ],
        readmes: [
            { title: 'The spec', path: 'demos/openapi/spec/README.md' },
            { title: 'The client', path: 'demos/openapi/client/README.md' },
            { title: 'The database', path: 'demos/openapi/database/README.md' },
            { title: 'The server', path: 'demos/openapi/server/README.md' },
            { title: 'In Go', path: 'demos/openapi/go/README.md' },
        ],
        uses: [
            'juniper',
            'juniper-arbitrary',
            'genever',
            'populate-files',
            'pg-dolly',
            'pg-dolly-schema',
            'idempotency-keys',
            'haywire',
            'mocha-chain',
        ],
        pages: [{ text: 'Overview', link: '' }],
    },
    {
        slug: 'mcp-server',
        title: 'MCP server',
        pitch: 'An MCP server that makes the notes API easy for AI agents to use, with tools shaped around tasks, OAuth with step-up scopes, and token exchange so it calls the API as the agent’s user.',
        source: 'demos/agents/mcp',
        files: [
            { label: 'Tools', path: 'demos/agents/mcp/src/lib/tools.ts' },
            { label: 'Token exchange', path: 'demos/agents/mcp/src/lib/exchange.ts' },
            { label: 'Composition', path: 'demos/agents/mcp/src/lib/module.ts' },
            { label: 'The test stack', path: 'demos/agents/mcp/test/helpers/stack.ts' },
            { label: 'Tool tests', path: 'demos/agents/mcp/test/integration/tools.spec.ts' },
            {
                label: 'Authorization tests',
                path: 'demos/agents/mcp/test/integration/auth.spec.ts',
            },
        ],
        uses: ['haywire', 'pg-dolly', 'mocha-chain'],
        related: ['agent-cli', 'openapi'],
        pages: [{ text: 'Overview', link: '' }],
    },
    {
        slug: 'fetch-middleware',
        title: 'Fetch middleware',
        pitch: 'Middleware around fetch, in the shape of Go’s RoundTripper: each concern of sending a request (auth, retries, limits) is a plugin, with a bearer token renewed once for a burst of refusals, and Ky retrying only what’s safe to send again.',
        source: 'demos/fetch-middleware',
        files: [
            { label: 'Compose', path: 'demos/fetch-middleware/src/lib/compose.ts' },
            { label: 'Bearer token', path: 'demos/fetch-middleware/src/lib/bearer.ts' },
            { label: 'Ky as the sender', path: 'demos/fetch-middleware/src/lib/ky.ts' },
            { label: 'Tests', path: 'demos/fetch-middleware/test/unit' },
        ],
        uses: ['mocha-chain'],
        related: ['agent-cli', 'mcp-server'],
        pages: [{ text: 'Overview', link: '' }],
    },
    {
        slug: 'agent-cli',
        title: 'CLI for agents',
        pitch: 'A CLI that makes the notes API easy for AI agents with a shell, with one short command per task and a login that starts from nothing but the API’s URL.',
        source: 'demos/agents/cli',
        files: [
            { label: 'Commands', path: 'demos/agents/cli/src/commands' },
            { label: 'OAuth', path: 'demos/agents/cli/src/lib/oauth.ts' },
            { label: 'API client', path: 'demos/agents/cli/src/lib/notes.ts' },
            { label: 'Session file', path: 'demos/agents/cli/src/lib/session.ts' },
            { label: 'Composition', path: 'demos/agents/cli/src/container.ts' },
            { label: 'Integration tests', path: 'demos/agents/cli/test/integration/cli.spec.ts' },
            { label: 'Browser stand-in', path: 'demos/agents/cli/test/helpers/browser.ts' },
        ],
        uses: ['haywire', 'haywire-launcher', 'entry-script', 'pg-dolly', 'mocha-chain'],
        related: ['openapi'],
        pages: [{ text: 'Overview', link: '' }],
    },
    {
        slug: 'local-ingress',
        title: 'Local ingress',
        pitch: 'A Vite dev server behind one machine-wide Caddy, so every worktree has its own https://<worktree>.<repo>.localhost, with a locally trusted certificate, hot reload through the proxy, and tunnels for phones.',
        source: 'demos/local-ingress',
        files: [
            { label: 'Vite config', path: 'demos/local-ingress/src/vite-config.ts' },
            {
                label: 'Dev server integration test',
                path: 'demos/local-ingress/test/integration/dev-server.spec.ts',
            },
            { label: 'Run with only Docker', path: 'demos/local-ingress/run' },
            { label: 'The ingress', path: 'tools/local-ingress' },
            { label: 'Its Caddyfile', path: 'tools/local-ingress/Caddyfile' },
            { label: 'Devcontainer labels', path: '.devcontainer/docker-compose.yml' },
        ],
        uses: ['mocha-chain'],
        pages: [{ text: 'Overview', link: '' }],
    },
];

/**
 * The infrastructure this repository runs on, written up like a demo: the same shape, but real, deployed
 * systems rather than examples, so `related` names other infrastructure entries. Pages live in
 * `src/infrastructure/<slug>/`.
 */
export const infrastructure: readonly Infrastructure[] = [
    {
        slug: 'nx-cache',
        title: 'Hosted Nx cache',
        pitch: 'One Nx cache shared by CI and every devcontainer, on a Cloudflare Worker and R2. Anyone can read from it, and only CI on main can write to it, using GitHub OIDC. The Worker is deployed with wrangler, and OpenTofu manages its bucket and tokens.',
        source: 'infra/nx-cache',
        surface: ['infra/nx-cache/tofu/*.tf', 'infra/nx-cache/worker/src/**/*.ts'],
        files: [
            { label: 'The Worker', path: 'infra/nx-cache/worker/src/handle.ts' },
            { label: 'OIDC check', path: 'infra/nx-cache/worker/src/github-oidc.ts' },
            {
                label: 'Worker tests',
                path: 'infra/nx-cache/worker/test/integration/worker.spec.ts',
            },
            { label: 'wrangler config', path: 'infra/nx-cache/worker/wrangler.jsonc' },
            { label: 'OpenTofu', path: 'infra/nx-cache/tofu' },
            { label: 'Cache server', path: '.devcontainer/nx-cache-server.mjs' },
            { label: 'CI', path: '.github/workflows/ci.yml' },
            { label: 'Setup runbook', path: 'infra/nx-cache/README.md' },
        ],
        uses: [],
        pages: [{ text: 'Overview', link: '' }],
    },
];

/**
 * The framework section: how this repository's setup works and how another repository adopts it.
 * Each page, `docs/src/framework/<link>.md` (`''` is the overview), is the source of its text: the
 * matching skill points here rather than repeating it.
 */
export const framework: readonly {
    readonly text: string;
    readonly link: string;
    readonly pitch: string;
}[] = [
    {
        text: 'Overview',
        link: '',
        pitch: "This repository's setup as a framework another repository can adopt.",
    },
    {
        text: 'Principles',
        link: 'principles',
        pitch: 'The principles behind the setup, and why: the bar for a package, versions, support floors, dependencies, lint, generated content, workarounds, committing and verifying.',
    },
    {
        text: 'Adoption tiers',
        link: 'adoption',
        pitch: 'Four tiers of adopting the setup, from published checks to the whole devcontainer and CI: what each installs, buys and costs.',
    },
    {
        text: 'Getting started',
        link: 'getting-started',
        pitch: 'From an empty directory to a first package that passes verify, with the published Nx plugin and its generators.',
    },
];

/**
 * Whether a package's overview has anything to show under "Related": related packages (declared on
 * either side), or demos that use it.
 */
export const hasRelated = (slug: string): boolean =>
    packages.some(
        pkg =>
            (pkg.slug === slug && (pkg.related?.length ?? 0) > 0) ||
            (pkg.related?.includes(slug) ?? false)
    ) || demos.some(demo => demo.uses.includes(slug));
