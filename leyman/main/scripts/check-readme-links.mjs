// Checks that the README and WHY files of every published package in the workspace link only to absolute URLs, or to
// a heading of the same file.
//
// npmjs.com renders the published copies, and doesn't resolve a relative link inside a monorepo package (so
// `./WHY-PACKAGE.md` 404s there). An in-page anchor must be the one GitHub gives the heading: github-slugger's slug of
// its text, with `-1`, `-2`... for repeats. An `id` or `name` attribute in HTML counts too.
//
// Files are parsed as GitHub Flavored Markdown, so links in code (fenced, indented or inline) are not links. Links are
// those of link, image and definition nodes, and the `href` and `src` attributes in HTML.

import { readFileSync } from 'node:fs';
import path from 'node:path';
import GithubSlugger from 'github-slugger';
import { fromMarkdown } from 'mdast-util-from-markdown';
import { gfmFromMarkdown } from 'mdast-util-gfm';
import { toString as nodeText } from 'mdast-util-to-string';
import { gfm } from 'micromark-extension-gfm';
import { visibleFiles } from './visible-files.mjs';

const workspaceRoot = path.resolve(import.meta.dirname, '../../..');
const { files } = visibleFiles(workspaceRoot);

const workspaceYaml = readFileSync(path.join(workspaceRoot, 'pnpm-workspace.yaml'), 'utf8');
const yamlLines = workspaceYaml.split('\n');
const packagesStart = yamlLines.indexOf('packages:');
const packagesEnd = yamlLines.findIndex((line, i) => i > packagesStart && /^[^\s#]/v.test(line));
const patterns = (packagesStart === -1 ? [] : yamlLines.slice(packagesStart + 1, packagesEnd))
    .map(line => /^\s*- '?(?<pattern>[^\s']+)'?$/v.exec(line)?.groups?.pattern)
    .filter(pattern => pattern !== undefined);
// The patterns apply in order, so a later `!pattern` leaves out what an earlier one matched
const isPackage = directory => {
    let isMatch = false;
    for (const pattern of patterns) {
        isMatch = pattern.startsWith('!')
            ? isMatch && !path.matchesGlob(directory, pattern.slice(1))
            : isMatch || path.matchesGlob(directory, pattern);
    }
    return isMatch;
};

const publishedDirectories = new Set(
    files
        .filter(file => path.posix.basename(file) === 'package.json')
        .map(file => path.posix.dirname(file))
        .filter(directory => isPackage(directory))
        .filter(
            directory =>
                !JSON.parse(
                    readFileSync(path.join(workspaceRoot, directory, 'package.json'), 'utf8')
                ).private
        )
);
const markdownFiles = files.filter(
    file =>
        publishedDirectories.has(path.posix.dirname(file)) &&
        /^(?:README|WHY-.*)\.md$/v.test(path.posix.basename(file))
);

const htmlLinkPattern = /\b(?:href|src)\s*=\s*["'](?<url>[^"']*)["']/giv;
const htmlAnchorPattern = /\b(?:id|name)\s*=\s*["'](?<anchor>[^"']+)["']/giv;
// A scheme (`https:`, `mailto:`), or `//` for the page's own
const absolutePattern = /^(?:[a-z][\d+\-.a-z]*:|\/\/)/iv;

/**
 * Every node of a tree, depth first, in document order.
 *
 * @param node - an mdast node
 * @returns it and each node under it
 */
const nodesOf = node => [node, ...(node.children ?? []).flatMap(child => nodesOf(child))];

/**
 * What is wrong with a link, if anything.
 *
 * @param url - where the link points, as written
 * @param anchors - the anchors of the file it's in
 * @returns the problem, or nothing
 */
const linkProblem = (url, anchors) => {
    if (!url.startsWith('#')) {
        return absolutePattern.test(url) ? undefined : `${url || '(empty)'} is relative`;
    }
    try {
        return anchors.has(decodeURIComponent(url.slice(1)))
            ? undefined
            : `${url} matches no heading's anchor in the file`;
    } catch {
        return `${url} has a % that doesn't start an escape`;
    }
};

/**
 * The problems with a Markdown file's links.
 *
 * @param file - path from the workspace root
 * @returns each problem, with its line
 */
const fileProblems = file => {
    const tree = fromMarkdown(readFileSync(path.join(workspaceRoot, file), 'utf8'), {
        extensions: [gfm()],
        mdastExtensions: [gfmFromMarkdown()],
    });
    const nodes = nodesOf(tree);
    const slugger = new GithubSlugger();
    const anchors = new Set(
        nodes.flatMap(node => {
            if (node.type === 'heading') {
                return slugger.slug(nodeText(node, { includeHtml: false }));
            }
            return node.type === 'html'
                ? node.value
                      .matchAll(htmlAnchorPattern)
                      .map(({ groups }) => groups.anchor)
                      .toArray()
                : [];
        })
    );
    return nodes
        .flatMap(node => {
            if (['definition', 'image', 'link'].includes(node.type)) {
                return { line: node.position.start.line, url: node.url };
            }
            return node.type === 'html'
                ? node.value
                      .matchAll(htmlLinkPattern)
                      .map(({ groups }) => ({ line: node.position.start.line, url: groups.url }))
                      .toArray()
                : [];
        })
        .map(({ line, url }) => {
            const problem = linkProblem(url, anchors);
            return problem && `${file}:${line}: ${problem}`;
        })
        .filter(problem => problem !== undefined);
};

const problems = markdownFiles.flatMap(file => fileProblems(file));

if (problems.length > 0) {
    console.error(
        [
            'npmjs.com renders these links from published READMEs and WHY files, where they lead nowhere.',
            'Link to an absolute URL (another package by its npm page, a repo file by its GitHub URL),',
            "or to an anchor GitHub gives one of the file's headings:",
            ...problems.map(problem => `  ${problem}`),
        ].join('\n')
    );
    process.exitCode = 1;
}
