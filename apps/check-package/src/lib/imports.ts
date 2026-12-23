import type { Reference, References } from './references.js';
import type { Tarball, TarballPackageJson } from './tarball.js';
import { isBuiltin } from 'node:module';
import Path from 'node:path/posix';
import { targets } from './entry-points.js';
import { findReferences, isDeclaration } from './references.js';

const isJavaScript = (file: string): boolean => /\.[cm]?jsx?$/v.test(file);

const declarationExtensions = ['.d.ts', '.d.cts', '.d.mts'];

/**
 * What may follow the path in a relative import. An import with none of them works in Node.js only when it is exact, but
 * bundlers and `require` look for these, and Are The Types Wrong reports the imports that Node.js can't resolve.
 */
const extensions = ['.js', '.cjs', '.mjs', '.jsx', '.json', '.node', '.ts', '.cts', '.mts', '.tsx'];

/**
 * Finds the published file a path refers to.
 *
 * @param files - the paths in the tarball
 * @param path - relative to the package
 * @param isTypes - whether it is for types, which are beside the JavaScript: `a.d.ts` for `a.js`, `a.d.css.ts` for `a.css`
 * @returns the file, or `null`
 */
const findFile = (files: ReadonlySet<string>, path: string, isTypes: boolean): string | null => {
    const normalized = Path.normalize(path).replace(/\/$/v, '');
    if (normalized === '.') {
        // The package's own directory, whose `package.json` names its entry point
        return 'package.json';
    }
    const { dir, ext, name } = Path.parse(normalized);
    const stem = Path.join(dir, name);
    const extension = ext.slice(1);
    const beside = isTypes
        ? [
              `${stem}.d.${extension.replace(/^(?<module>[cm]?)[jt]sx?$/v, '$<module>ts')}`,
              `${stem}.d.${extension}.ts`,
              `${stem}.${extension.replace(/^(?<module>[cm]?)js$/v, '$<module>ts')}`,
              `${stem}.tsx`,
          ]
        : [];
    const implied = [...(isTypes ? declarationExtensions : []), ...extensions];
    const candidates = [
        ...beside,
        normalized,
        ...implied.map(suffix => `${normalized}${suffix}`),
        ...implied.map(suffix => `${normalized}/index${suffix}`),
        `${normalized}/package.json`,
    ];
    return candidates.find(file => files.has(file)) ?? null;
};

/**
 * The name of the package a specifier is in.
 *
 * @param specifier - such as `@scope/name/file.js`
 * @returns such as `@scope/name`
 */
const packageNameOf = (specifier: string): string =>
    specifier.split('/', specifier.startsWith('@') ? 2 : 1).join('/');

/**
 * The package on DefinitelyTyped with the types of another.
 *
 * @param name - such as `react` or `@scope/name`
 * @returns such as `@types/react` or `@types/scope__name`
 */
const typesPackageOf = (name: string): string =>
    `@types/${name.replace(/^@(?<scope>[^\/]+)\//v, '$<scope>__')}`;

/**
 * Whether a name matches a pattern with at most one `*`, as in `imports` and `declare module '*.css'`.
 *
 * @param pattern - pattern, or exact name
 * @param name - name to match
 * @returns what `*` stands for (`''` for an exact name), or `null` when it doesn't match
 */
const matchPattern = (pattern: string, name: string): string | null => {
    const [prefix = '', suffix] = pattern.split('*', 2);
    if (suffix === undefined) {
        return pattern === name ? '' : null;
    }
    return name.length >= prefix.length + suffix.length &&
        name.startsWith(prefix) &&
        name.endsWith(suffix)
        ? name.slice(prefix.length, name.length - suffix.length)
        : null;
};

/**
 * The files that consumers of a package load, or read types from, by name.
 *
 * @param packageJson - its entry points
 * @param packageJson.bin - each field, as in `package.json`
 * @param packageJson.browser - each field, as in `package.json`
 * @param packageJson.exports - each field, as in `package.json`
 * @param packageJson.main - each field, as in `package.json`
 * @param packageJson.module - each field, as in `package.json`
 * @param packageJson.types - each field, as in `package.json`
 * @param packageJson.typesVersions - each field, as in `package.json`
 * @param packageJson.typings - each field, as in `package.json`
 * @param files - the paths in the tarball
 * @returns the entry points that are published, with their types
 */
const entryFiles = (
    { bin, browser, exports, main, module, types, typesVersions, typings }: TarballPackageJson,
    files: ReadonlySet<string>
): string[] =>
    targets([exports, main ?? 'index.js', module, browser, types, typings, typesVersions, bin])
        .flatMap(target => {
            const pattern = Path.normalize(target);
            return pattern.includes('*')
                ? [...files].filter(file => matchPattern(pattern, file) !== null)
                : pattern;
        })
        .flatMap(path => [findFile(files, path, false), findFile(files, path, true)])
        .filter(file => file !== null);

/**
 * What a specifier starting with `#` may resolve to, by the `imports` of `package.json`, under any condition.
 *
 * @param imports - the field
 * @param specifier - such as `#internal/a.js`
 * @returns the targets, empty when nothing matches
 */
const importsTargets = (imports: unknown, specifier: string): readonly string[] => {
    const matches = Object.entries((imports ?? {}) as Readonly<Record<string, unknown>>)
        .map(([pattern, value]) => ({ pattern, value, rest: matchPattern(pattern, specifier) }))
        .filter(({ rest }) => rest !== null)
        // An exact name first, then the longest pattern, as Node.js chooses
        .toSorted(
            (a, b) =>
                Number(a.pattern.includes('*')) - Number(b.pattern.includes('*')) ||
                b.pattern.length - a.pattern.length
        );
    const [match] = matches;
    return match === undefined
        ? []
        : targets(match.value).map(target => target.replaceAll('*', () => match.rest!));
};

/**
 * Checks that every module the published JavaScript and declarations refer to is there once the package is installed: a
 * relative import is a published file, and any other is the package itself, a Node.js module, or a package in
 * `dependencies`, `peerDependencies` or `optionalDependencies`. In the workspace the same import works for a
 * `devDependency` or a file that isn't published, so nothing else notices.
 *
 * It starts from the entry points and follows the imports, so files no consumer loads (published tests or examples)
 * aren't checked. It would rather miss a problem than report one that isn't: a module that is only loaded where its
 * absence is handled isn't checked, nor a URL or a scheme of another runtime (`bun:`), and one condition of `imports`
 * that resolves is enough.
 *
 * @param tarball - the packed package
 * @param tarball.files - the paths in it
 * @param tarball.packageJson - its entry points, `imports` and dependencies
 * @param tarball.read - reads one of its files
 * @returns each problem found
 */
export const importProblems = ({
    files,
    packageJson,
    read,
}: Pick<Tarball, 'files' | 'packageJson' | 'read'>): string[] => {
    const published = new Set(files);
    const installed = new Set([
        packageJson.name,
        ...Object.keys(packageJson.dependencies ?? {}),
        ...Object.keys(packageJson.optionalDependencies ?? {}),
        ...Object.keys(packageJson.peerDependencies ?? {}),
    ]);
    const parsed = new Map<string, References>();
    const parse = (file: string): References => {
        const found = parsed.get(file) ?? findReferences(file, read(file));
        parsed.set(file, found);
        return found;
    };
    // Directories with a `package.json` of their own
    const scopes = files
        .filter(file => file.endsWith('/package.json'))
        .map(file => `${Path.dirname(file)}/`);
    const ambientModules = files
        .filter(file => isDeclaration(file))
        .flatMap(file => parse(file).ambientModules);

    const isInstalled = (specifier: string, isTypes: boolean): boolean => {
        const name = packageNameOf(specifier);
        if (installed.has(name) || isBuiltin(name)) {
            return true;
        }
        return (
            isTypes &&
            // `/// <reference types="node" />`
            (name === 'node' ||
                installed.has(typesPackageOf(name)) ||
                ambientModules.some(pattern => matchPattern(pattern, specifier) !== null))
        );
    };

    /**
     * Resolves one import.
     *
     * @param file - the file it is in
     * @param specifier - what it names
     * @returns the published file, if that is what it is, and whether it resolves
     */
    const resolve = (
        file: string,
        specifier: string
    ): { readonly file: string | null; readonly isResolved: boolean } => {
        const isTypes = isDeclaration(file);
        // A path or URL of the platform it runs on, such as `node:fs`, `bun:sqlite` or `https://...`, an encoded one, or
        // one that the `package.json` of a directory maps
        if (
            /^(?:\/|[a-z][\w+\-.]*:)/iv.test(specifier) ||
            specifier.includes('%') ||
            (specifier.startsWith('#') && scopes.some(scope => file.startsWith(scope)))
        ) {
            return { file: null, isResolved: true };
        }
        if (/^\.\.?(?:\/|$)/v.test(specifier)) {
            const [path = ''] = specifier.split(/[#?]/v, 1);
            const found = findFile(published, Path.join(Path.dirname(file), path), isTypes);
            return { file: found, isResolved: found !== null };
        }
        if (specifier.startsWith('#')) {
            const resolved = importsTargets(packageJson.imports, specifier).map(target =>
                target.startsWith('.')
                    ? findFile(published, target, isTypes)
                    : isInstalled(target, isTypes)
            );
            return {
                file: resolved.find(target => typeof target === 'string') ?? null,
                isResolved: resolved.some(target => target !== null && target !== false),
            };
        }
        return { file: null, isResolved: isInstalled(specifier, isTypes) };
    };

    // Files that import each thing that doesn't resolve
    const unresolved = new Map<string, string[]>();
    const report = (file: string, { line, specifier }: Reference): void => {
        const isPublishedFile = specifier.startsWith('.') || specifier.startsWith('#');
        const problem = isPublishedFile
            ? `"${specifier}" isn't published`
            : `"${packageNameOf(specifier)}" isn't in "dependencies", "peerDependencies" or "optionalDependencies"`;
        const place = `${file}:${line}`;
        unresolved.set(problem, [...(unresolved.get(problem) ?? []), place]);
    };

    const visited = new Set<string>();
    const visit = (file: string): void => {
        const isCode = isJavaScript(file) || isDeclaration(file);
        if (!isCode || visited.has(file)) {
            return;
        }
        visited.add(file);
        for (const reference of parse(file).references) {
            const resolved = resolve(file, reference.specifier);
            if (resolved.file !== null) {
                visit(resolved.file);
            } else if (!resolved.isResolved) {
                report(file, reference);
            }
        }
    };
    for (const file of entryFiles(packageJson, published)) {
        visit(file);
    }
    return unresolved
        .entries()
        .map(([problem, places]) => {
            // By UTF-16 code unit, so the file named doesn't depend on which was reached first
            const [first = '', ...others] = places.toSorted(
                (a, b) => Number(a > b) - Number(a < b)
            );
            const more = others.length === 0 ? '' : ` (and ${others.length} more)`;
            return `imports: ${problem}, but ${first}${more} imports it.`;
        })
        .toArray()
        .toSorted((a, b) => Number(a > b) - Number(a < b));
};
