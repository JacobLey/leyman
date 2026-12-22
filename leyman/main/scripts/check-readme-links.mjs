// Checks the links that nothing else follows:
//
// - Those of every published package's Markdown (its README, `WHY-*.md`, `SPEC.md`...; a changelog is written by
//   changesets), which may only be absolute URLs or name a heading of the same file. npmjs.com renders the published
//   copies, and doesn't resolve a relative link inside a monorepo package (so `./WHY-PACKAGE.md` 404s there).
// - Those from any Markdown file to a page of the docs site, by its full URL: the page must exist, under exactly that
//   path, since GitHub Pages answers `/guide/` with a 404 when the page is `guide.md`. The site's own build never sees
//   them.
// - Those between the site's pages. VitePress's build fails on a missing page, but doesn't look at anchors.
//
// The last two only when the workspace has a docs site: `docs/.vitepress/projects.ts` exports its `siteUrl`, and its
// pages are in `docs/src/`.
//
// An anchor must be the one its reader gets: GitHub's slug of a heading's text, or VitePress's on the site, with `-1`,
// `-2`... for repeats. An `id` or `name` attribute in HTML counts too.
//
// Files are parsed as GitHub Flavored Markdown, so links in code (fenced, indented or inline) are not links. Links are
// those of link, image and definition nodes, and the `href` and `src` attributes in HTML.

import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import GithubSlugger from 'github-slugger';
import { fromMarkdown } from 'mdast-util-from-markdown';
import { gfmFromMarkdown } from 'mdast-util-gfm';
import { toString as nodeText } from 'mdast-util-to-string';
import { gfm } from 'micromark-extension-gfm';
import { visibleFiles } from './visible-files.mjs';
import { workspacePackages } from './workspace-packages.mjs';

const workspaceRoot = path.resolve(import.meta.dirname, '../../..');
const { files } = visibleFiles(workspaceRoot);

const publishedDirectories = new Set(
    workspacePackages(workspaceRoot, files)
        .filter(({ json }) => !json.private)
        .map(({ directory }) => directory)
);
// `CHANGELOG.md` keeps the links each release was written with
const markdownFiles = files.filter(
    file => file.endsWith('.md') && path.posix.basename(file) !== 'CHANGELOG.md'
);

const sitePages = 'docs/src/';
const siteRegistry = path.join(workspaceRoot, 'docs/.vitepress/projects.ts');
/**
 * Where the docs site is published, ending in `/`, or `null` when the workspace has none.
 */
const { siteUrl } = existsSync(siteRegistry)
    ? await import(pathToFileURL(siteRegistry).href)
    : { siteUrl: null };

const htmlLinkPattern = /\b(?:href|src)\s*=\s*["'](?<url>[^"']*)["']/giv;
const htmlAnchorPattern = /\b(?:id|name)\s*=\s*["'](?<anchor>[^"']+)["']/giv;
// A scheme (`https:`, `mailto:`), or `//` for the page's own
const absolutePattern = /^(?:[a-z][\d+\-.a-z]*:|\/\/)/iv;
// A page's settings, which GitHub Flavored Markdown would read as a heading
const frontmatterPattern = /^---\n.*?\n---\n/sv;
// An anchor written on a heading: `## Title {#anchor}`
const customAnchorPattern = /\{#(?<anchor>[\w\-]+)\}\s*$/v;

// Runs of the characters a slug writes as one `-`
const separatorPattern = /[\s!"#$%&'\(\)*+,\-.\/:;<=>?@\[\\\]^_`\{\|\}~‘’“”]+/gv;

/**
 * VitePress's slug of a heading's text, which is that of mdit-vue.
 * See https://github.com/mdit-vue/mdit-vue/blob/v3.0.2/packages/shared/src/slugify.ts.
 *
 * @param text - the heading's text
 * @returns its anchor, before any suffix for a repeat
 */
const siteSlug = text =>
    text
        .normalize('NFKD')
        .replaceAll(/[\u{300}-\u{36F}]/gv, '')
        .replaceAll(separatorPattern, '-')
        // Each run is one `-` by now
        .replaceAll(/^-|-$/gv, '')
        .replace(/^\d/v, '_$&')
        .toLowerCase();

/**
 * Gives each anchor of a site page once, as VitePress does: the slug, then `-1`, `-2`... for repeats.
 *
 * @returns a function from a heading's text to its anchor
 */
const siteSlugger = () => {
    const taken = new Set();
    return text => {
        const slug = customAnchorPattern.exec(text)?.groups.anchor ?? siteSlug(text);
        let anchor = slug;
        let repeat = 0;
        while (taken.has(anchor)) {
            repeat += 1;
            anchor = `${slug}-${repeat}`;
        }
        taken.add(anchor);
        return anchor;
    };
};
const githubSlugger = () => {
    const slugger = new GithubSlugger();
    return text => slugger.slug(text);
};

/**
 * Every node of a tree, depth first, in document order.
 *
 * @param node - an mdast node
 * @returns it and each node under it
 */
const nodesOf = node => [node, ...(node.children ?? []).flatMap(child => nodesOf(child))];

/**
 * A Markdown file's links and the anchors its reader can link to.
 *
 * @param file - path from the workspace root
 * @returns each link's line and URL as written, and the anchors
 */
const readMarkdown = file => {
    const isSitePage = siteUrl !== null && file.startsWith(sitePages);
    const content = readFileSync(path.join(workspaceRoot, file), 'utf8');
    const markdown = isSitePage
        ? content.replace(frontmatterPattern, frontmatter => frontmatter.replaceAll(/[^\n]/gv, ''))
        : content;
    const nodes = nodesOf(
        fromMarkdown(markdown, { extensions: [gfm()], mdastExtensions: [gfmFromMarkdown()] })
    );
    const slug = isSitePage ? siteSlugger() : githubSlugger();
    const anchors = new Set(
        nodes.flatMap(node => {
            if (node.type === 'heading') {
                return slug(nodeText(node, { includeHtml: false }));
            }
            return node.type === 'html'
                ? node.value
                      .matchAll(htmlAnchorPattern)
                      .map(({ groups }) => groups.anchor)
                      .toArray()
                : [];
        })
    );
    const links = nodes.flatMap(node => {
        if (['definition', 'image', 'link'].includes(node.type)) {
            return { line: node.position.start.line, url: node.url };
        }
        return node.type === 'html'
            ? node.value
                  .matchAll(htmlLinkPattern)
                  .map(({ groups }) => ({ line: node.position.start.line, url: groups.url }))
                  .toArray()
            : [];
    });
    return { anchors, links };
};
const markdown = new Map(markdownFiles.map(file => [file, readMarkdown(file)]));

/**
 * An anchor as its page has it.
 *
 * @param hash - what follows a URL's `#`
 * @returns it with escapes decoded, or `null` when a `%` doesn't start an escape
 */
const decodeAnchor = hash => {
    try {
        return decodeURIComponent(hash);
    } catch {
        return null;
    }
};

/**
 * What is wrong with a link in published Markdown, if anything.
 *
 * @param url - where the link points, as written
 * @param anchors - the anchors of the file it's in
 * @returns the problem, or `null`
 */
const publishedProblem = (url, anchors) => {
    if (!url.startsWith('#')) {
        return absolutePattern.test(url) ? null : `${url || '(empty)'} is relative`;
    }
    const anchor = decodeAnchor(url.slice(1));
    if (anchor === null) {
        return `${url} has a % that doesn't start an escape`;
    }
    return anchors.has(anchor) ? null : `${url} matches no heading's anchor in the file`;
};

/**
 * What is wrong with a link to a page of the docs site, if anything.
 *
 * @param url - where the link points: the site's full URL from anywhere, or a path or anchor from one of its pages
 * @param file - the file it's in
 * @returns the problem, or `null`, also when it links somewhere else
 */
const siteProblem = (url, file) => {
    const isFullUrl = url.startsWith(siteUrl);
    if (!isFullUrl && (!file.startsWith(sitePages) || absolutePattern.test(url))) {
        return null;
    }
    const base = `${siteUrl}${isFullUrl ? '' : file.slice(sitePages.length)}`;
    // On the site a leading `/` is the site's root, not the host's
    const { origin, pathname, hash } = new URL(
        /^\/(?!\/)/v.test(url) ? `${siteUrl}${url.slice(1)}` : url,
        base
    );
    const pagePath = decodeURIComponent(`${origin}${pathname}`).slice(siteUrl.length);
    // A file the build writes, such as `llms.txt`, isn't a page
    if (/\.(?!md$)\w+$/v.test(pagePath)) {
        return null;
    }
    const page = path.posix.join(
        sitePages,
        /(?:^|\/)$/v.test(pagePath) ? `${pagePath}index.md` : `${pagePath.replace(/\.md$/v, '')}.md`
    );
    const target = markdown.get(page);
    if (target === undefined) {
        return `${url} names no page of the site (there is no ${page})`;
    }
    const written = decodeAnchor(hash.slice(1));
    // VitePress turns the anchor of a link between pages into a slug, and leaves any other URL as it is
    const anchor = isFullUrl || written === null ? written : siteSlug(written);
    return hash === '' || target.anchors.has(anchor)
        ? null
        : `${url} matches no heading's anchor in ${page}`;
};

const problemsWith = check =>
    markdown
        .entries()
        .flatMap(([file, { anchors, links }]) =>
            links.flatMap(({ line, url }) => {
                const problem = check({ file, anchors, url });
                return problem === null ? [] : `${file}:${line}: ${problem}`;
            })
        )
        .toArray();

const published = problemsWith(({ file, anchors, url }) =>
    publishedDirectories.has(path.posix.dirname(file)) ? publishedProblem(url, anchors) : null
);
const site = siteUrl === null ? [] : problemsWith(({ file, url }) => siteProblem(url, file));

if (published.length > 0) {
    console.error(
        [
            "These links lead nowhere from a published copy of a package's Markdown, such as its page on npmjs.com.",
            'Link to an absolute URL (another package by its npm page, a repo file by its GitHub URL),',
            "or to an anchor GitHub gives one of the file's headings:",
            ...published.map(problem => `  ${problem}`),
        ].join('\n')
    );
    process.exitCode = 1;
}
if (site.length > 0) {
    console.error(
        [
            'These links lead to a page or a heading the docs site does not have. A page is linked without .md, and',
            "with a trailing / only when it is a directory's index.md:",
            ...site.map(problem => `  ${problem}`),
        ].join('\n')
    );
    process.exitCode = 1;
}
