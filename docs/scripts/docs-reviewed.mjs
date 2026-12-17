/**
 * Keeps each documented package's hand-written pages in step with the package, by recording what
 * they were last reviewed against. A page can't be generated from code, and a build can't tell a
 * page that describes old behavior from a current one, so the next best thing is to notice when the
 * package's public surface changes and ask for the pages to be read again.
 *
 * The public surface of a package (an entry of `packages` in `docs/.vitepress/projects.ts`) is,
 * for each of its `sources`: its README, its `WHY-*.md`, and the declarations reachable from its
 * `package.json` `exports` and `types` (following relative and `#` imports, and imports of
 * workspace packages with no pages of their own, so a declaration only internal code imports is
 * left out), and any JSON file it exports, such as a schema; plus the files its `surface` globs match, which must include a CLI's flags. An
 * infrastructure entry's is its source's README and its `surface`. Each file's path and SHA-256,
 * with line endings normalized, is recorded beside the pages, in `reviewed.txt`, so a renamed
 * declaration file counts as a change too. It reads only files, not Git, so it runs the same on
 * uncommitted work and in Dagger, whose source has no `.git`.
 *
 * `--check` (the `check-docs-reviewed` target, in `verify`) fails when a recorded hash differs from
 * the file's, naming the files that changed and the pages to read. Given slugs instead, it records
 * the current surface of those entries (the `docs-reviewed` target), which says the pages were read
 * against it, whether they needed an edit or not. Nothing else writes `reviewed.txt`, or the check
 * would pass itself.
 */
import { createHash } from 'node:crypto';
import { existsSync, globSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import ts from 'typescript';
import { workspacePackages } from '../../leyman/main/scripts/workspace-packages.mjs';
import { infrastructure, packages } from '../.vitepress/projects.ts';

const root = path.resolve(import.meta.dirname, '../..');

/**
 * A problem with the docs or the packages that someone has to fix, printed as its message alone, unlike a bug in this
 * script, which keeps its stack trace.
 */
class ReviewError extends Error {}
const stampName = 'reviewed.txt';
const checkCommand = 'nx run @leyman/docs:check-docs-reviewed';
const stampCommand = 'nx run @leyman/docs:docs-reviewed --';

const readText = filePath => readFileSync(path.join(root, filePath), 'utf8');
const byPath = (a, b) => (a < b ? -1 : a > b ? 1 : 0);

/**
 * The pages of an entry that are written by hand, from its `pages` in `projects.ts`. A `why` page
 * is generated from the WHY file, so there is nothing to read there.
 *
 * @param pages - the entry's pages
 * @returns each page's file, relative to the entry's directory
 */
const handWritten = pages =>
    pages.flatMap(page => {
        if ('items' in page) {
            return handWritten(page.items);
        }
        if (page.link === 'why') {
            return [];
        }
        return [page.link === '' ? 'index.md' : `${page.link}.md`];
    });

const entries = [
    ...packages.map(({ slug, sources, surface = [], pages }) => ({
        slug,
        directory: `docs/src/packages/${slug}`,
        sources,
        surface,
        pages: handWritten(pages),
    })),
    ...infrastructure.map(({ slug, source, surface = [], pages }) => ({
        slug,
        directory: `docs/src/infrastructure/${slug}`,
        sources: [source],
        surface,
        pages: handWritten(pages),
    })),
];
/**
 * The entries by slug.
 *
 * @returns each entry by its slug
 * @throws when two entries share a slug
 */
const bySlug = () => {
    const entriesBySlug = new Map();
    for (const entry of entries) {
        if (entriesBySlug.has(entry.slug)) {
            throw new ReviewError(`Two entries of projects.ts have the slug ${entry.slug}`);
        }
        entriesBySlug.set(entry.slug, entry);
    }
    return entriesBySlug;
};

/**
 * A path whose declarations a published package has: a built module or a declaration file. A
 * TypeScript source (such as a `types` condition pointing into `src/`) isn't published.
 */
const builtFile = /\.(?:[cm]?js|d\.[cm]?ts)$/v;
/**
 * A path a package exports as data rather than a module, such as a JSON Schema: it has no
 * declarations, so the file itself is its surface.
 */
const dataFile = /\.json$/v;
/**
 * The declaration file TypeScript reads for a module path, as written in `exports` or an import.
 *
 * @param modulePath - a `.js`, `.mjs` or `.cjs` path, or a declaration file
 * @returns its `.d.ts`, `.d.mts` or `.d.cts`
 * @throws for any other path, such as one without an extension
 */
const declarationOf = modulePath => {
    if (!builtFile.test(modulePath)) {
        throw new ReviewError(`Can't tell which declarations ${modulePath} has`);
    }
    return modulePath.replace(/(?<!\.d)\.(?<kind>[cm]?)js$/v, '.d.$<kind>ts');
};

/**
 * The targets of a `package.json` `exports` or `imports` value, in the order TypeScript tries them
 * for an ES module: `types`, `import`, `node`, then `default`.
 *
 * @param value - a path, a conditions object, an array of fallbacks, or `null`
 * @returns the paths
 */
const conditionTargets = value => {
    if (typeof value === 'string') {
        return [value];
    }
    if (value === null) {
        return [];
    }
    if (Array.isArray(value)) {
        return value.flatMap(inner => conditionTargets(inner));
    }
    return ['types', 'import', 'node', 'default']
        .filter(key => Object.hasOwn(value, key))
        .flatMap(key => conditionTargets(value[key]));
};

/**
 * Every path an `exports` value names, under any condition.
 *
 * @param value - `exports`, or a value inside it
 * @returns the paths
 */
const exportedPaths = value => {
    if (typeof value === 'string') {
        return [value];
    }
    if (value === null || value === undefined) {
        return [];
    }
    return Object.values(value).flatMap(inner => exportedPaths(inner));
};

/**
 * `exports` as a map from subpath (`.`, `./xsd`) to value, also when written as one value for `.`.
 *
 * @param exports - a package's `exports`
 * @returns the map
 */
const exportsBySubpath = exports =>
    typeof exports === 'object' &&
    exports !== null &&
    !Array.isArray(exports) &&
    Object.keys(exports).some(key => key.startsWith('.'))
        ? exports
        : { '.': exports };

/**
 * Finds the key of a `package.json` `imports` or `exports` map that a specifier matches, as Node
 * does: an exact key, or else the `*` pattern with the longest prefix (then the longest key).
 * See https://nodejs.org/api/esm.html#resolution-algorithm-specification (PATTERN_KEY_COMPARE).
 *
 * @param map - `imports`, or `exports` by subpath
 * @param specifier - `#internal/x.js`, or a subpath such as `./xsd`
 * @returns the matched value, with `*` in its targets replaced; `undefined` when nothing matches
 */
const matchKey = (map, specifier) => {
    if (Object.hasOwn(map, specifier) && !specifier.includes('*')) {
        return conditionTargets(map[specifier]);
    }
    const [best] = Object.keys(map)
        .filter(key => {
            const [prefix, suffix, ...rest] = key.split('*');
            return (
                suffix !== undefined &&
                rest.length === 0 &&
                specifier.length >= prefix.length + suffix.length &&
                specifier.startsWith(prefix) &&
                specifier.endsWith(suffix)
            );
        })
        .toSorted((a, b) => b.indexOf('*') - a.indexOf('*') || b.length - a.length);
    if (best === undefined) {
        return undefined;
    }
    const [prefix, suffix] = best.split('*');
    const middle = specifier.slice(prefix.length, specifier.length - suffix.length);
    return conditionTargets(map[best]).map(target => target.replaceAll('*', middle));
};

/**
 * Every module a declaration file names: in an import or export (`export * as x from` included,
 * which `ts.preProcessFile` misses), an `import()` type, an `import x = require()` and a module
 * augmentation; and the files of its `/// <reference path>`s, which are always relative.
 *
 * @param file - the file, from the root
 * @returns the specifiers, as written, and the referenced files, from the root
 */
const moduleReferences = file => {
    const sourceFile = ts.createSourceFile(file, readText(file), ts.ScriptTarget.Latest);
    const specifiers = [];
    const visit = node => {
        const named =
            ts.isImportDeclaration(node) || ts.isExportDeclaration(node)
                ? node.moduleSpecifier
                : ts.isImportTypeNode(node) && ts.isLiteralTypeNode(node.argument)
                  ? node.argument.literal
                  : ts.isExternalModuleReference(node)
                    ? node.expression
                    : ts.isModuleDeclaration(node)
                      ? node.name
                      : undefined;
        if (named && ts.isStringLiteral(named)) {
            specifiers.push(named.text);
        }
        ts.forEachChild(node, visit);
    };
    visit(sourceFile);
    return {
        specifiers,
        referenced: sourceFile.referencedFiles.map(({ fileName }) =>
            path.posix.join(path.posix.dirname(file), fileName)
        ),
    };
};

/**
 * Every workspace package's directory, by name.
 */
const workspacePackagesByName = new Map(
    workspacePackages(root).map(({ directory, json }) => [json.name, directory])
);
/**
 * The directories of every package the site documents, whose declarations its own pages cover.
 */
const documentedSources = new Set(packages.flatMap(({ sources }) => sources));

/**
 * A package's `package.json`, checked for what the walk can't follow.
 *
 * @param directory - the package's directory, from the root
 * @returns its `package.json`
 * @throws on `typesVersions`, or on an export that is neither a module nor `./package.json`
 */
const readPackage = directory => {
    const packageJson = JSON.parse(readText(`${directory}/package.json`));
    if (packageJson.typesVersions !== undefined) {
        throw new ReviewError(
            `${directory}/package.json has typesVersions, which docs-reviewed.mjs doesn't follow`
        );
    }
    for (const [subpath, value] of Object.entries(exportsBySubpath(packageJson.exports))) {
        if (subpath === './package.json') {
            continue;
        }
        for (const target of exportedPaths(value)) {
            if (!builtFile.test(target) && !dataFile.test(target)) {
                throw new ReviewError(
                    `${directory}/package.json exports ${subpath} as ${target}, which docs-reviewed.mjs can't find declarations for`
                );
            }
            if (target.includes('*')) {
                throw new ReviewError(
                    `${directory}/package.json: docs-reviewed.mjs doesn't support subpath patterns in exports yet`
                );
            }
        }
    }
    return packageJson;
};

/**
 * The declaration files a package's users can reach: those its `exports` and `types` name, and
 * every file they import, transitively, by a relative path, a `#` import, or the name of a
 * workspace package with no pages of its own (whose types this package's users see as its own,
 * such as parse-cwd's `Directory`). A documented workspace package's declarations are its own
 * pages' business, and anything else is outside the workspace.
 *
 * @param source - the package's directory, from the root
 * @returns the files, from the root, none for a command line tool that exports no module
 * @throws when a file is missing, which means a package isn't built, or an import can't be
 * resolved, or a package without a `bin` exports no module
 */
const declarations = source => {
    const packageJson = readPackage(source);
    const entryPoints = [...exportedPaths(packageJson.exports), packageJson.types]
        .filter(entryPoint => typeof entryPoint === 'string' && builtFile.test(entryPoint))
        .map(entryPoint => path.posix.join(source, declarationOf(entryPoint)));
    if (entryPoints.length === 0) {
        // A command line tool may export no module: its surface is then its `bin`'s flags, which `surfaceFiles` requires
        if (packageJson.bin !== undefined) {
            return [];
        }
        throw new ReviewError(`${source}/package.json exports no module`);
    }
    const packagesByDirectory = new Map([[source, packageJson]]);
    const resolveTarget = (directory, targets, what) => {
        const target = targets?.find(candidate => builtFile.test(candidate));
        if (target === undefined) {
            throw new ReviewError(`${what} matches nothing in ${directory}/package.json`);
        }
        return { file: path.posix.join(directory, declarationOf(target)), directory };
    };
    const found = new Set();
    const queue = [
        ...entryPoints,
        // A JSON export is read by its users as it is, so the file is its own declaration
        ...Object.entries(exportsBySubpath(packageJson.exports))
            .filter(([subpath]) => subpath !== './package.json')
            .flatMap(([, value]) => exportedPaths(value))
            .filter(target => dataFile.test(target))
            .map(target => path.posix.join(source, target)),
    ].map(file => ({ file, directory: source }));
    while (queue.length > 0) {
        const { file, directory } = queue.pop();
        if (found.has(file)) {
            continue;
        }
        if (!existsSync(path.join(root, file))) {
            const { name } = packagesByDirectory.get(directory);
            throw new ReviewError(
                `${file} doesn't exist: build ${name} first (nx run ${name}:build)`
            );
        }
        found.add(file);
        if (dataFile.test(file)) {
            continue;
        }
        const { specifiers, referenced } = moduleReferences(file);
        queue.push(...referenced.map(reference => ({ file: reference, directory })));
        for (const specifier of specifiers) {
            if (specifier.startsWith('.')) {
                queue.push({
                    file: declarationOf(path.posix.join(path.posix.dirname(file), specifier)),
                    directory,
                });
                continue;
            }
            if (specifier.startsWith('#')) {
                const { imports = {} } = packagesByDirectory.get(directory);
                queue.push(
                    resolveTarget(directory, matchKey(imports, specifier), `${file}: ${specifier}`)
                );
                continue;
            }
            const name = /^(?:@[^\/]+\/)?[^\/]+/v.exec(specifier)[0];
            const dependency = workspacePackagesByName.get(name);
            if (
                dependency === undefined ||
                (documentedSources.has(dependency) && dependency !== directory)
            ) {
                continue;
            }
            if (!packagesByDirectory.has(dependency)) {
                packagesByDirectory.set(dependency, readPackage(dependency));
            }
            const { exports } = packagesByDirectory.get(dependency);
            const subpath = `.${specifier.slice(name.length)}`;
            queue.push(
                resolveTarget(
                    dependency,
                    matchKey(exportsBySubpath(exports), subpath),
                    `${file}: ${specifier}`
                )
            );
        }
    }
    return [...found];
};

/**
 * The package that holds a repo path, by its nearest `package.json`.
 *
 * @param repoPath - a path, from the root
 * @returns the package's directory and name, or `undefined` outside any package
 */
const owningPackage = repoPath => {
    for (let directory = repoPath; directory !== '.'; directory = path.posix.dirname(directory)) {
        if (existsSync(path.join(root, directory, 'package.json'))) {
            return { directory, name: JSON.parse(readText(`${directory}/package.json`)).name };
        }
    }
    return undefined;
};

/**
 * The files that make up an entry's public surface (see the top of this file).
 *
 * @param entry - a package or infrastructure entry
 * @returns the files, from the root, sorted
 * @throws when a `surface` glob matches nothing, or a source with a `bin` has no `surface` glob
 * matching a file in its `src/`, where its CLI's flags are defined
 */
const surfaceFiles = entry => {
    const files = new Set();
    const globbed = entry.surface.flatMap(pattern => {
        const matches = globSync(pattern, { cwd: root }).map(match =>
            match.split(path.sep).join('/')
        );
        if (matches.length === 0) {
            const literal = pattern.split('/').filter(segment => !/[\*\?\[\{]/v.test(segment));
            const owner = owningPackage(literal.join('/'));
            const built = /(?:^|\/)(?:dist|out)(?:\/|$)/v.test(pattern);
            throw new ReviewError(
                owner && built
                    ? `The surface of ${entry.slug} in projects.ts names ${pattern}, which matches nothing: build ${owner.name} first (nx run ${owner.name}:build)`
                    : `The surface of ${entry.slug} in projects.ts names ${pattern}, which matches nothing`
            );
        }
        return matches;
    });
    for (const source of entry.sources) {
        for (const name of readdirSync(path.join(root, source))) {
            if (name === 'README.md' || /^WHY-.+\.md$/v.test(name)) {
                files.add(`${source}/${name}`);
            }
        }
        if (!existsSync(path.join(root, source, 'package.json'))) {
            continue;
        }
        for (const file of declarations(source)) {
            files.add(file);
        }
        const { bin } = JSON.parse(readText(`${source}/package.json`));
        if (bin !== undefined && !globbed.some(file => file.startsWith(`${source}/src/`))) {
            throw new ReviewError(
                `${source} has a bin, but no glob in the surface of ${entry.slug} in projects.ts matches a file in its src/: add the files that define its CLI's flags`
            );
        }
    }
    for (const file of globbed) {
        files.add(file);
    }
    return [...files].toSorted(byPath);
};

/**
 * Where to look for what changed in a surface file. Built declarations are gitignored, so for one
 * in `dist/` this names the source it is emitted from, or the package's `src/`.
 *
 * @param file - a surface file, from the root
 * @returns the file, with its source when it has one
 */
const describe = file => {
    const built = /^(?<directory>.+?)\/dist\/(?<rest>.+)\.d\.(?<kind>[cm]?)ts$/v.exec(file);
    if (!built) {
        return file;
    }
    const { directory, rest, kind } = built.groups;
    const source = [`${kind}ts`, `${kind}tsx`]
        .map(extension => `${directory}/src/${rest}.${extension}`)
        .find(candidate => existsSync(path.join(root, candidate)));
    return `${file} (${source ? `from ${source}` : `diff ${directory}/src/`})`;
};

const hashFile = filePath =>
    createHash('sha256').update(readText(filePath).replaceAll('\r\n', '\n')).digest('hex');

const currentSurface = entry =>
    new Map(surfaceFiles(entry).map(filePath => [filePath, hashFile(filePath)]));

/**
 * The surface an entry's pages were last reviewed against.
 *
 * @param entry - a package or infrastructure entry
 * @returns each file's hash, or `null` when the pages have never been reviewed
 * @throws on a line that isn't a comment or `<hash>  <file>`
 */
const reviewedSurface = entry => {
    const stampPath = `${entry.directory}/${stampName}`;
    if (!existsSync(path.join(root, stampPath))) {
        return null;
    }
    const reviewed = new Map();
    for (const [index, line] of readText(stampPath).split('\n').entries()) {
        if (line === '' || line.startsWith('#')) {
            continue;
        }
        const match = /^(?<hash>[\da-f]{64}) {2}(?<file>\S.*)$/v.exec(line);
        if (!match) {
            throw new ReviewError(
                `${stampPath}:${index + 1}: expected "<sha256>  <file>"; rewrite it with ${stampCommand} ${entry.slug}`
            );
        }
        reviewed.set(match.groups.file, match.groups.hash);
    }
    return reviewed;
};

const stamp = entry => {
    const surface = currentSurface(entry);
    const stampPath = `${entry.directory}/${stampName}`;
    writeFileSync(
        path.join(root, stampPath),
        [
            `# Written by docs/scripts/docs-reviewed.mjs: the public surface of ${entry.slug} that the pages`,
            '# in this directory were last read against, each file with its SHA-256 (line endings normalized).',
            `# \`${checkCommand}\` fails when one changes. Once the pages are right again,`,
            `# rewrite this file with \`${stampCommand} ${entry.slug}\`, never by hand.`,
            ...[...surface].map(([file, hash]) => `${hash}  ${file}`),
            '',
        ].join('\n')
    );
    console.log(`Wrote ${stampPath} (${surface.size} files)`);
};

/**
 * What changed in an entry's surface since its pages were last reviewed.
 *
 * @param entry - a package or infrastructure entry
 * @returns a report, or `null` when nothing changed
 */
const problem = entry => {
    const reviewed = reviewedSurface(entry);
    const current = currentSurface(entry);
    const pages = `${entry.pages.join(', ')} in ${entry.directory}/`;
    if (reviewed === null) {
        return `${entry.slug}: ${entry.directory}/${stampName} doesn't exist. Read ${pages}, then record the review.`;
    }
    const changes = [
        ...[...current]
            .filter(([file, hash]) => reviewed.has(file) && reviewed.get(file) !== hash)
            .map(([file]) => `  changed  ${describe(file)}`),
        ...[...current.keys()]
            .filter(file => !reviewed.has(file))
            .map(file => `  added    ${describe(file)}`),
        ...[...reviewed.keys()]
            .filter(file => !current.has(file))
            .map(file => `  removed  ${describe(file)}`),
    ];
    if (changes.length === 0) {
        return null;
    }
    return [
        `${entry.slug}: its public surface changed since its pages were last reviewed:`,
        ...changes,
        `Read ${pages} against the change, fix what it made wrong or left out, then record the review.`,
    ].join('\n');
};

const main = () => {
    const entriesBySlug = bySlug();
    const args = process.argv.slice(2);
    if (args.includes('--check')) {
        const failing = entries
            .map(entry => ({ entry, report: problem(entry) }))
            .filter(({ report }) => report !== null);
        const directories = new Set(entries.map(({ directory }) => directory));
        const orphans = globSync(`docs/src/*/*/${stampName}`, { cwd: root })
            .map(file => path.dirname(file).split(path.sep).join('/'))
            .filter(directory => !directories.has(directory));
        if (orphans.length > 0) {
            console.error(
                orphans
                    .map(
                        directory =>
                            `${directory}/${stampName} belongs to no package or infrastructure entry in projects.ts: delete it`
                    )
                    .join('\n')
            );
            process.exitCode = 1;
            return;
        }
        if (failing.length > 0) {
            console.error(
                [
                    ...failing.map(({ report }) => report),
                    `Record the review once the pages match, edited or not:\n  ${stampCommand} ${failing.map(({ entry }) => entry.slug).join(' ')}`,
                ].join('\n\n')
            );
            process.exitCode = 1;
            return;
        }
        console.log(
            `The pages of ${entries.length} entries were reviewed against their current surface.`
        );
    } else if (args.length > 0) {
        const unknown = args.filter(slug => !entriesBySlug.has(slug));
        if (unknown.length > 0) {
            throw new ReviewError(
                `No package or infrastructure entry in projects.ts has the slug ${unknown.join(', ')}`
            );
        }
        for (const slug of args) {
            stamp(entriesBySlug.get(slug));
        }
    } else {
        throw new ReviewError(
            `Pass --check, or the slugs of the entries whose pages you reviewed: ${stampCommand} <slug>...`
        );
    }
};

try {
    main();
} catch (error) {
    if (!(error instanceof ReviewError)) {
        throw error;
    }
    console.error(error.message);
    process.exitCode = 1;
}
