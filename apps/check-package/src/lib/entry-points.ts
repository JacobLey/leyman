import type { TarballPackageJson } from './tarball.js';
import Path from 'node:path/posix';

/**
 * Every file a field of `package.json` names, under any condition: the strings in it, however deep.
 *
 * @param value - a field, such as `exports` or one of its subpaths
 * @returns the strings, in order
 */
export const targets = (value: unknown): readonly string[] => {
    if (typeof value === 'string') {
        return [value];
    }
    return typeof value === 'object' && value !== null
        ? Object.values(value).flatMap(nested => targets(nested))
        : [];
};

/**
 * Splits `exports` into its subpaths.
 *
 * @param exports - the field, which may name one target, or conditions, for the package itself
 * @returns each subpath (`.`, `./styles.css`) and what it resolves to
 */
const subpaths = (exports: unknown): readonly (readonly [string, unknown])[] => {
    const entries =
        typeof exports === 'object' && exports !== null && !Array.isArray(exports)
            ? Object.entries(exports)
            : [];
    return entries.some(([key]) => key.startsWith('.')) ? entries : [['.', exports]];
};

const codeExtensions: ReadonlySet<string> = new Set([
    // Such as `./*`, which may be anything
    '',
    '.cjs',
    '.cts',
    '.js',
    '.jsx',
    '.mjs',
    '.mts',
    '.node',
    '.ts',
    '.tsx',
]);

const hasExtension = (value: unknown, extensions: ReadonlySet<string>): boolean =>
    targets(value).some(target => extensions.has(Path.extname(target)));

/**
 * The subpaths of `exports` that resolve to neither code nor JSON, such as `./styles.css`: a bundler or the user reads
 * them, so there is no module for Node.js or TypeScript to resolve.
 *
 * @param exports - one target, or an object of conditions or subpaths
 * @returns each key, or `.` when `exports` has none
 */
export const assetSubpaths = (exports: unknown): string[] =>
    subpaths(exports)
        .filter(([, value]) => !hasExtension(value, new Set([...codeExtensions, '.json'])))
        .map(([subpath]) => subpath);

/**
 * Whether other code can import the package. It can't when the package has only a `bin`, or exports only files that
 * aren't code.
 *
 * @param packageJson - its entry points
 * @param files - the paths in the tarball
 * @returns whether there is a module to import
 */
export const isImportable = (
    { exports, main, module, types, typings }: TarballPackageJson,
    files: readonly string[]
): boolean =>
    exports === undefined
        ? [main, module, types, typings].some(field => field !== undefined) ||
          files.includes('index.js')
        : hasExtension(exports, codeExtensions);
