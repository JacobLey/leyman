/**
 * Type-checks the site's examples as its build does, without building the site: each code block goes through VitePress's
 * Markdown renderer with the site's config, and so through twoslash.
 *
 *     nx run @leyman/docs:check-pages                                             every page, in a minute or two
 *     nx run @leyman/docs:check-pages -- packages/lease-cache/guides/clients.md   the pages named, in seconds
 *
 * A page is named by its path in `docs/src/`, with or without that prefix. Every failing block is reported, each error at
 * its line in the page, and any fails the run. The build stops at a page's first.
 *
 * Examples compile against the packages' `dist/`, which the target builds first. Only the examples are checked: the
 * build also renders the components and fails on a dead link, and `check-readme-links` checks anchors.
 */
import { existsSync, globSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { createMarkdownRenderer, resolveConfig } from 'vitepress';

const docs = path.join(import.meta.dirname, '..');
const pagesDirectory = path.join(docs, 'src');
const prefix = 'docs/src/';

const named = process.argv.slice(2).map(page => page.replace(/^(?:\.\/)?docs\/src\//v, ''));
const missing = named.filter(
    page => !page.endsWith('.md') || !existsSync(path.join(pagesDirectory, page))
);
if (missing.length > 0) {
    throw new Error(`Not a page in ${prefix}: ${missing.join(', ')}`);
}
const pages = named.length > 0 ? named : globSync('**/*.md', { cwd: pagesDirectory }).toSorted();

// twoslash resolves an example's imports from the working directory
process.chdir(docs);
const { markdown } = await resolveConfig(docs, 'build', 'production');
const renderer = await createMarkdownRenderer(pagesDirectory, markdown, '/');

// Before throwing, twoslash's transformer prints the start of the block to `console.error`
const print = console.error;
console.error = () => {};

/**
 * What twoslash found wrong with a block.
 *
 * @param error - what rendering it threw
 * @param code - the block's code
 * @param line - the page's line the code starts on, from 1
 * @returns each error with its line in the page, or the whole message at the block's own when it names no position
 */
const problemsIn = (error, code, line) => {
    // `[2345] 282 - Argument of type…`, where 282 is a position in the code, then any lines that explain it further
    const problems = error.message
        .matchAll(/^ {2}\[(?<id>\d+)\] (?<position>\d+) - (?<text>.*(?:\n {2,}(?!\[\d+\] ).*)*)/gmv)
        .map(({ groups: { id, position, text } }) => ({
            line: line + code.slice(0, Number(position)).split('\n').length - 1,
            text: `error TS${id}: ${text}`,
        }))
        .toArray();
    return problems.length > 0 ? problems : [{ line, text: error.message.trim() }];
};

/**
 * Checks every code block of a page.
 *
 * @param page - its path in `docs/src/`
 * @returns each problem, as `docs/src/<page>:<line> - <problem>`
 */
const checkPage = async page => {
    const file = path.join(pagesDirectory, page);
    // Without its settings, but with their lines, so that line numbers hold
    const source = readFileSync(file, 'utf8').replace(/^---\n.*?\n---\n/sv, settings =>
        settings.replaceAll(/[^\n]/gv, '')
    );
    const lines = source.split('\n');
    const environment = () => ({ path: file, relativePath: page, cleanUrls: true });
    const blocks = renderer.parse(source, environment()).filter(({ type }) => type === 'fence');
    const problems = [];
    for (const { content, info, map, markup } of blocks) {
        const [start] = map;
        // A block taken from a file (`<<< path`) has its content only once rendered, and is reported at that line
        const isImport = lines[start].trimStart().startsWith('<<<');
        const block = isImport ? lines[start].trim() : `${markup}${info}\n${content}${markup}\n`;
        try {
            await renderer.renderAsync(block, environment());
        } catch (error) {
            problems.push(
                ...problemsIn(error, isImport ? '' : content, start + (isImport ? 1 : 2))
            );
        }
    }
    return problems.map(({ line, text }) => `${prefix}${page}:${line} - ${text}`);
};

let failing = 0;
for (const page of pages) {
    const problems = await checkPage(page);
    if (problems.length > 0) {
        failing += 1;
        print(problems.join('\n'));
    }
}
console.log(`Pages checked: ${pages.length}, with errors: ${failing}`);
process.exit(failing > 0 ? 1 : 0);
