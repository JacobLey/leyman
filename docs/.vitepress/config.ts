import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { transformerTwoslash } from '@shikijs/vitepress-twoslash';
import ts from 'typescript';
import { type DefaultTheme, defineConfigWithTheme } from 'vitepress';
import {
    categories,
    type Demo,
    demos,
    framework,
    hasRelated,
    infrastructure,
    type Links,
    type Page,
    packages,
    siteUrl,
} from './projects.js';
import { readmePackages } from './readme-packages.js';

const tsConfigPath = fileURLToPath(new URL('../tsconfig.twoslash.json', import.meta.url));
const { options: compilerOptions, errors } = ts.convertCompilerOptionsFromJson(
    JSON.parse(readFileSync(tsConfigPath, 'utf8')).compilerOptions,
    dirname(tsConfigPath)
);
if (errors.length > 0) {
    throw new Error(ts.formatDiagnostics(errors, ts.createCompilerHost({})));
}

const repoRoot = fileURLToPath(new URL('../../', import.meta.url));
const srcDir = fileURLToPath(new URL('../src/', import.meta.url));

/**
 * Version-controlled directories that CI's Dagger pipeline leaves out of its source (see `New` in
 * `dagger/main.go`), so a change to them doesn't invalidate the cache.
 */
const ciExcluded = ['.agents', '.claude', '.devcontainer', '.github', '.vscode'];

/**
 * Whether a repo path exists, or can't be checked here: it is inside a directory CI excludes, and
 * that whole directory is absent. Any full checkout still checks it, so a moved file fails the
 * build before it reaches CI.
 */
const existsOrExcluded = (path: string): boolean =>
    existsSync(`${repoRoot}${path}`) ||
    ciExcluded.some(dir => path.startsWith(`${dir}/`) && !existsSync(`${repoRoot}${dir}`));

/**
 * The npm name of a package's source directory.
 */
const npmName = (source: string): string =>
    (JSON.parse(readFileSync(`${repoRoot}${source}/package.json`, 'utf8')) as { name: string })
        .name;

/**
 * Fails the build when the registry and the repo disagree: a source path that moved, a slug that
 * names nothing, a pages directory with no entry, or a documented package whose `homepage` and
 * README don't point at its pages, or that isn't one of the site's `devDependencies`. Nx hashes
 * the README and changelog read here as dependencies' `package-docs` (`vitepress-build` in
 * `nx.json`), so a package outside them would replay a stale result.
 */
const checkRegistry = (): void => {
    const problems: string[] = [];
    const { devDependencies = {} } = JSON.parse(
        readFileSync(`${repoRoot}docs/package.json`, 'utf8')
    ) as { devDependencies?: Record<string, string> };
    const packageSlugs = new Set(packages.map(({ slug }) => slug));
    const demoSlugs = new Set(demos.map(({ slug }) => slug));
    const infrastructureSlugs = new Set(infrastructure.map(({ slug }) => slug));
    for (const { slug, sources, related = [] } of packages) {
        for (const source of sources) {
            for (const file of ['package.json', 'CHANGELOG.md']) {
                if (!existsSync(`${repoRoot}${source}/${file}`)) {
                    problems.push(`Package ${slug}: no ${file} in ${source}`);
                }
            }
            const pageUrl = `${siteUrl}packages/${slug}/`;
            if (existsSync(`${repoRoot}${source}/package.json`)) {
                const { homepage } = JSON.parse(
                    readFileSync(`${repoRoot}${source}/package.json`, 'utf8')
                ) as { homepage?: string };
                if (homepage !== pageUrl) {
                    problems.push(
                        `Package ${slug}: ${source}/package.json "homepage" is not ${pageUrl}`
                    );
                }
                const name = npmName(source);
                if (!Object.hasOwn(devDependencies, name)) {
                    problems.push(
                        `Package ${slug}: ${name} is not in docs/package.json "devDependencies"`
                    );
                }
            }
            const readme = existsSync(`${repoRoot}${source}/README.md`)
                ? readFileSync(`${repoRoot}${source}/README.md`, 'utf8')
                : '';
            if (!readme.includes(`](${pageUrl})`)) {
                problems.push(`Package ${slug}: ${source}/README.md doesn't link ${pageUrl}`);
            }
        }
        for (const other of related) {
            if (!packageSlugs.has(other)) {
                problems.push(`Package ${slug}: related package ${other} is not documented`);
            }
        }
    }
    // Infrastructure entries have a demo's shape, and `related` names entries of the same list
    for (const [kind, entries, slugs] of [
        ['Demo', demos, demoSlugs],
        ['Infrastructure', infrastructure, infrastructureSlugs],
    ] as const) {
        for (const { slug, source, files, uses, related = [] } of entries) {
            for (const path of [source, ...files.map(file => file.path)]) {
                if (!existsOrExcluded(path)) {
                    problems.push(`${kind} ${slug}: ${path} does not exist`);
                }
            }
            for (const used of uses) {
                if (!packageSlugs.has(used)) {
                    problems.push(`${kind} ${slug}: used package ${used} is not documented`);
                }
            }
            for (const other of related) {
                if (!slugs.has(other)) {
                    problems.push(`${kind} ${slug}: related ${other} does not exist`);
                }
            }
        }
    }
    for (const [section, slugs] of [
        ['packages', packageSlugs],
        ['demos', demoSlugs],
        ['infrastructure', infrastructureSlugs],
    ] as const) {
        for (const entry of readdirSync(`${srcDir}${section}`, { withFileTypes: true })) {
            if (entry.isDirectory() && !slugs.has(entry.name)) {
                problems.push(`src/${section}/${entry.name} has no entry in projects.ts`);
            }
        }
    }
    // Overview pages place the generated blocks themselves, so their markdown shows what renders.
    // "Related" is there exactly when it has something to show.
    for (const [section, slug, related] of [
        ...packages.map(({ slug }) => ['packages', slug, hasRelated(slug)] as const),
        ...demos.map(({ slug }) => ['demos', slug, undefined] as const),
        ...infrastructure.map(({ slug }) => ['infrastructure', slug, undefined] as const),
    ]) {
        const path = `src/${section}/${slug}/index.md`;
        const page = existsSync(`${srcDir}${section}/${slug}/index.md`)
            ? readFileSync(`${srcDir}${section}/${slug}/index.md`, 'utf8')
            : '';
        if (!page.includes('<ProjectHeader />')) {
            problems.push(`${path} is missing <ProjectHeader /> under its title`);
        }
        if (related !== undefined && page.includes('<ProjectRelated />') !== related) {
            problems.push(
                related
                    ? `${path} is missing "## Related" with <ProjectRelated />`
                    : `${path} has <ProjectRelated />, with nothing related to show`
            );
        }
    }
    // Framework pages are single files, each listed once
    const frameworkFiles = new Set(framework.map(({ link }) => `${link || 'index'}.md`));
    for (const file of frameworkFiles) {
        if (!existsSync(`${srcDir}framework/${file}`)) {
            problems.push(`Framework: src/framework/${file} does not exist`);
        }
    }
    for (const file of readdirSync(`${srcDir}framework`)) {
        if (!frameworkFiles.has(file)) {
            problems.push(`src/framework/${file} has no entry in projects.ts`);
        }
    }
    if (problems.length > 0) {
        throw new Error(`docs/.vitepress/projects.ts:\n${problems.join('\n')}`);
    }
};
checkRegistry();

/**
 * A path's page on GitHub. A path CI excludes is linked as a file (GitHub redirects a directory's
 * `blob` URL to its `tree`).
 */
const github = (path: string): string =>
    `https://github.com/JacobLey/leyman/${existsSync(`${repoRoot}${path}`) && statSync(`${repoRoot}${path}`).isDirectory() ? 'tree' : 'blob'}/main/${path}`;

/**
 * GitHub links of each demo or infrastructure entry: its source and its `files`.
 */
const showcaseLinks = (entries: readonly Demo[]): Links['demos'] =>
    Object.fromEntries(
        entries.map(({ slug, source, files }) => [
            slug,
            {
                source: github(source),
                files: files.map(({ label, path }) => ({ label, url: github(path) })),
            },
        ])
    );

const links: Links = {
    packages: Object.fromEntries(
        packages.map(({ slug, sources }) => [
            slug,
            sources.map(source => {
                const name = npmName(source);
                return {
                    name,
                    npm: `https://www.npmjs.com/package/${name}`,
                    source: github(source),
                    changelog: github(`${source}/CHANGELOG.md`),
                };
            }),
        ])
    ),
    demos: showcaseLinks(demos),
    infrastructure: showcaseLinks(infrastructure),
};

const toSidebarItem = (base: string, page: Page): DefaultTheme.SidebarItem =>
    'items' in page
        ? { text: page.text, items: page.items.map(item => toSidebarItem(base, item)) }
        : { text: page.text, link: `${base}${page.link}` };

/**
 * The categories with at least one package that has pages here: a menu links only those.
 */
const menuCategories = categories.filter(category =>
    packages.some(pkg => pkg.category === category)
);

/**
 * Every package with pages here, grouped by category, with the pages of `open` (if any) expanded.
 */
const packagesSidebar = (open?: string): DefaultTheme.SidebarItem[] => [
    { text: 'All packages', link: '/packages/' },
    ...menuCategories.map(category => ({
        text: category,
        items: packages
            .filter(pkg => pkg.category === category)
            .map(({ slug, title, pages }) => ({
                text: title,
                collapsed: slug !== open,
                items: pages.map(page => toSidebarItem(`/packages/${slug}/`, page)),
            })),
    })),
];

/**
 * Every entry of a section of demos or infrastructure, with the pages of `open` (if any) expanded.
 */
const showcaseSidebar = (
    section: 'demos' | 'infrastructure',
    allText: string,
    entries: readonly Demo[],
    open?: string
): DefaultTheme.SidebarItem[] => [
    { text: allText, link: `/${section}/` },
    ...entries.map(({ slug, title, pages }) =>
        pages.length === 1
            ? { text: title, link: `/${section}/${slug}/` }
            : {
                  text: title,
                  collapsed: slug !== open,
                  items: pages.map(page => toSidebarItem(`/${section}/${slug}/`, page)),
              }
    ),
];

const demosSidebar = (open?: string): DefaultTheme.SidebarItem[] =>
    showcaseSidebar('demos', 'All demos', demos, open);

const infrastructureSidebar = (open?: string): DefaultTheme.SidebarItem[] =>
    showcaseSidebar('infrastructure', 'All infrastructure', infrastructure, open);

// One sidebar per package and demo (VitePress picks the longest matching path), so the current
// one is already expanded in the rendered HTML, rather than only after the page's script runs
const sidebar: DefaultTheme.SidebarMulti = Object.fromEntries([
    ['/packages/', packagesSidebar()],
    ...packages.map(({ slug }) => [`/packages/${slug}/`, packagesSidebar(slug)]),
    ['/demos/', demosSidebar()],
    ...demos.map(({ slug }) => [`/demos/${slug}/`, demosSidebar(slug)]),
    ['/infrastructure/', infrastructureSidebar()],
    ...infrastructure.map(({ slug }) => [`/infrastructure/${slug}/`, infrastructureSidebar(slug)]),
    [
        '/framework/',
        [
            {
                text: 'Framework',
                items: framework.map(({ text, link }) => ({ text, link: `/framework/${link}` })),
            },
        ],
    ],
]);

const flattenPages = (base: string, pages: readonly Page[]): { text: string; link: string }[] =>
    pages.flatMap(page =>
        'items' in page
            ? flattenPages(base, page.items)
            : [{ text: page.text, link: `${base}${page.link}` }]
    );

/**
 * Previous and next links, within one package or demo. VitePress would otherwise follow the
 * sidebar into the neighboring package.
 */
const pageOrder = new Map(
    [
        ...packages.map(({ slug, pages }) => flattenPages(`/packages/${slug}/`, pages)),
        ...demos.map(({ slug, pages }) => flattenPages(`/demos/${slug}/`, pages)),
        ...infrastructure.map(({ slug, pages }) => flattenPages(`/infrastructure/${slug}/`, pages)),
        flattenPages('/framework/', framework),
    ].flatMap(order =>
        order.map((page, index) => [
            page.link,
            { prev: order[index - 1] ?? false, next: order[index + 1] ?? false },
        ])
    )
);

/**
 * Writes a redirect page at `path` (under `outDir`, without `base`) to `target`, keeping the
 * `#hash`. A path ending in `/` gets an `index.html`, any other path a `.html` (served without it).
 */
const writeRedirect = (outDir: string, path: string, target: string): void => {
    const file = join(outDir, path.endsWith('/') ? `${path}index.html` : `${path}.html`);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(
        file,
        `<!doctype html>
<html lang="en">
<meta charset="utf-8">
<title>Moved</title>
<meta name="robots" content="noindex">
<link rel="canonical" href="${target}">
<meta http-equiv="refresh" content="0; url=${target}">
<script>location.replace(${JSON.stringify(target)} + location.hash)</script>
<p>This page moved to <a href="${target}">${target}</a>.</p>
</html>
`
    );
};

/**
 * Pages that moved to another site, by their path here (without `base`), kept so links to them
 * keep working: the blog lives on the personal site.
 */
const movedAway: readonly (readonly [path: string, target: string])[] = [
    ['blog/', 'https://jacobley.github.io/blog/'],
    [
        'blog/json-schema-to-typescript-compared',
        'https://jacobley.github.io/blog/json-schema-to-typescript-compared',
    ],
];

/**
 * Writes a redirect page at each moved path. Package pages used to be at the site root
 * (`/haywire/guides/scopes`), and those URLs are in published READMEs and ESLint rules' docs
 * links; their redirects are generated from the registry, so nothing is kept by hand. (Old demo
 * URLs need none: GitHub Pages redirects `/demos/openapi` to the directory `/demos/openapi/`
 * itself.) Pages that moved to another site are listed in `movedAway`.
 */
const writeRedirects = (outDir: string, base: string): void => {
    for (const { slug, pages } of packages) {
        for (const { link } of flattenPages(`/packages/${slug}/`, pages)) {
            writeRedirect(outDir, link.slice('/packages/'.length), `${base}${link.slice(1)}`);
        }
    }
    for (const [path, target] of movedAway) {
        writeRedirect(outDir, path, target);
    }
};

/**
 * Every published package as Markdown, a section per category: those with pages here link them,
 * and the rest their README.
 */
const packageList = (): string[] =>
    categories.flatMap(category => [
        '',
        `## ${category}`,
        '',
        ...packages
            .filter(pkg => pkg.category === category)
            .map(({ slug, title, pitch, sources }) => {
                const npm = sources
                    .map(source => {
                        const name = npmName(source);
                        return `[\`${name}\`](https://www.npmjs.com/package/${name}) ([README](${github(`${source}/README.md`)}))`;
                    })
                    .join(', ');
                return `- [${title}](${siteUrl}packages/${slug}/): ${pitch} npm: ${npm}`;
            }),
        ...readmePackages
            .filter(pkg => pkg.category === category)
            .map(
                ({ name, description, readme }) =>
                    `- [${name}](${readme}): ${description} npm: [\`${name}\`](https://www.npmjs.com/package/${name})`
            ),
    ]);

/**
 * Writes `/llms.txt` ([llmstxt.org](https://llmstxt.org/)): an index of every package, demo,
 * infrastructure entry and framework page for AI agents, with links to the pages, npm and GitHub.
 * Generated from the registry, so it lists exactly what the site does.
 */
const writeLlmsTxt = (outDir: string): void => {
    const showcase = (section: 'demos' | 'infrastructure', entries: readonly Demo[]): string[] =>
        entries.map(
            ({ slug, title, pitch, source }) =>
                `- [${title}](${siteUrl}${section}/${slug}/): ${pitch} Source: [${source}](${github(source)})`
        );
    const lines = [
        '# Leyman',
        '',
        '> Libraries in TypeScript, Go and Rust, the framework that builds and checks them, and demos tested against real services.',
        '',
        'Packages are published to npm. Each ships its README and `.d.ts` files (with JSDoc) in the tarball, matching the installed version; the pages below document the latest release, and a package without pages here links its README. Demos are never published: each is a small package tested against real services.',
        ...packageList(),
        '',
        '## Demos',
        '',
        ...showcase('demos', demos),
        '',
        '## Infrastructure',
        '',
        ...showcase('infrastructure', infrastructure),
        '',
        '## Framework',
        '',
        ...framework.map(
            ({ text, link, pitch }) => `- [${text}](${siteUrl}framework/${link}): ${pitch}`
        ),
    ];
    writeFileSync(join(outDir, 'llms.txt'), `${lines.join('\n')}\n`);
};

/**
 * The link to a page from its path in `src/`: `packages/haywire/index.md` is linked as
 * `packages/haywire/`, and any other page without its `.md`.
 */
const pageLink = (relativePath: string): string =>
    relativePath.replace(/(?<=^|\/)index\.md$/v, '').replace(/\.md$/v, '');

const nav: DefaultTheme.NavItem[] = [
    {
        text: 'Packages',
        activeMatch: '^/packages/',
        items: [
            { text: 'All packages', link: '/packages/' },
            ...menuCategories.map(category => ({
                text: category,
                items: packages
                    .filter(pkg => pkg.category === category)
                    .map(({ slug, title }) => ({ text: title, link: `/packages/${slug}/` })),
            })),
        ],
    },
    {
        text: 'Demos',
        activeMatch: '^/demos/',
        items: [
            { text: 'All demos', link: '/demos/' },
            ...demos.map(({ slug, title }) => ({ text: title, link: `/demos/${slug}/` })),
        ],
    },
    {
        text: 'Infrastructure',
        activeMatch: '^/infrastructure/',
        items: [
            { text: 'All infrastructure', link: '/infrastructure/' },
            ...infrastructure.map(({ slug, title }) => ({
                text: title,
                link: `/infrastructure/${slug}/`,
            })),
        ],
    },
    {
        text: 'Framework',
        activeMatch: '^/framework/',
        items: framework.map(({ text, link }) => ({ text, link: `/framework/${link}` })),
    },
];

export default defineConfigWithTheme<DefaultTheme.Config & { links: Links }>({
    title: 'Leyman',
    description:
        'Libraries in TypeScript, Go and Rust, the framework that builds and checks them, and demos tested against real services.',
    base: '/leyman/',
    // Tracked pages live in `src/` and the build in `dist/`, like every other project (see the
    // nx-tasks-reference skill)
    srcDir: 'src',
    outDir: 'dist',
    cacheDir: 'node_modules/.vitepress',
    cleanUrls: true,
    lastUpdated: false,
    head: [
        ['link', { rel: 'icon', type: 'image/svg+xml', href: '/leyman/favicon.svg' }],
        // Proves ownership of the site to Google Search Console. Not a secret: it only works for the
        // Google account that made it.
        [
            'meta',
            {
                name: 'google-site-verification',
                content: 'kpt0sH4Vqc3ICu7HCEQyGQESqJ3OfiKaGGSbo2VCu18',
            },
        ],
    ],
    // `sitemap.xml` at the site's root (under `base`), listing every page by its full URL. Redirect
    // pages aren't pages, so they aren't in it.
    sitemap: { hostname: siteUrl },
    markdown: {
        codeTransformers: [
            transformerTwoslash({
                // Every `ts` block is type-checked against the packages' built types, not only those
                // marked `twoslash`. A type error not expected with `// @errors` fails the build (the
                // dev server shows it inline instead).
                explicitTrigger: false,
                // Render `// ^?` results inline, pushing the code below down, rather than as a
                // popup over the text. Also shows them without JavaScript.
                queryRendering: 'line',
                twoslashOptions: {
                    compilerOptions,
                    // `typescript` is the `@typescript/typescript6` shim, which re-exports the real
                    // package but has no lib files of its own
                    tsLibDirectory: dirname(ts.getDefaultLibFilePath(compilerOptions)),
                },
            }),
        ],
        // `tsx` too, for code in libraries' JSDoc that twoslash shows in hovers (e.g. TanStack Query's)
        languages: ['js', 'ts', 'tsx', 'json', 'sh'],
    },
    buildEnd({ outDir, site }) {
        writeRedirects(outDir, site.base);
        writeLlmsTxt(outDir);
    },
    // What a link to a page shows when it is shared, and the one URL search engines file the page
    // under, however it was reached
    transformHead({ page, pageData, siteData, description }) {
        if (page === '404.md') {
            return [];
        }
        const url = `${siteUrl}${pageLink(page)}`;
        return [
            ['link', { rel: 'canonical', href: url }],
            ['meta', { property: 'og:type', content: 'website' }],
            ['meta', { property: 'og:site_name', content: siteData.title }],
            ['meta', { property: 'og:title', content: pageData.title || siteData.title }],
            ['meta', { property: 'og:description', content: description }],
            ['meta', { property: 'og:url', content: url }],
            ['meta', { name: 'twitter:card', content: 'summary' }],
        ];
    },
    transformPageData(pageData) {
        const order = pageOrder.get(`/${pageLink(pageData.relativePath)}`);
        if (order) {
            pageData.frontmatter.prev ??= order.prev;
            pageData.frontmatter.next ??= order.next;
        }
    },
    themeConfig: {
        search: {
            provider: 'local',
            options: {
                // The package list is drawn by a component, which the index would otherwise not see,
                // so a package without pages of its own could not be found
                async _render(source, env, md) {
                    const html = await md.renderAsync(
                        env.relativePath === 'packages/index.md'
                            ? source.replace('<PackageCards />', packageList().join('\n'))
                            : source,
                        env
                    );
                    return env.frontmatter?.search === false ? '' : html;
                },
            },
        },
        nav,
        socialLinks: [{ icon: 'github', link: 'https://github.com/JacobLey/leyman' }],
        editLink: {
            pattern: 'https://github.com/JacobLey/leyman/edit/main/docs/src/:path',
        },
        sidebar,
        links,
    },
});
