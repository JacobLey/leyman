import type { Ignore } from 'ignore';
import { readdir, readFile } from 'node:fs/promises';
import Path from 'node:path';
import ignore from 'ignore';
import { isPresent } from './installed.js';

/**
 * Top-level paths a package keeps out of `files` by default: ignore files, its source, tests, the
 * configs of its tools, and those of a repository that is the package.
 */
export const defaultNotPublished: readonly string[] = [
    // Never packed by npm or pnpm
    '.gitignore',
    '.npmignore',
    'CHANGELOG.md',
    // Notes on moving between versions, which the README links on GitHub
    'UPGRADING.md',
    'biome.json',
    'eslint.config.js',
    'project.json',
    'src',
    'test',
    'tsconfig.json',
    // Ambient declarations for untyped dependencies, used only to compile the source
    'types.d.ts',
    // The repository's own, when the package is the repository: its CI and its pnpm settings
    '.github',
    'pnpm-workspace.yaml',
];

/**
 * Top-level paths npm and pnpm never pack, even when `files` lists them, so they can't be published
 * and aren't checked: what both leave out, as npm's packer
 * (https://github.com/npm/npm-packlist/blob/v11.3.2/lib/index.js#L313-L330) and pnpm's
 * (https://github.com/pnpm/pnpm/blob/v12.15.0/pnpm/crates/fs-packlist/src/ignore_walk.rs#L103,
 * https://github.com/pnpm/pnpm/blob/v12.15.0/pnpm/crates/fs-packlist/src/ignore_walk.rs#L195-L201) list them.
 */
const neverPacked: ReadonlySet<string> = new Set([
    '.git',
    '.npmrc',
    'bun.lockb',
    'node_modules',
    'package-lock.json',
    'pnpm-lock.yaml',
    'yarn.lock',
]);

/**
 * A `.gitignore`: the directory it is in, and its rules.
 */
interface Gitignore {
    readonly directory: string;
    readonly rules: Ignore;
}

/**
 * Reads a directory's `.gitignore`. Its rules match case exactly, as in Git on Linux, so the result is the same on every
 * machine.
 *
 * @param directory - absolute path
 * @returns the `.gitignore`, if there is one
 */
const readGitignore = async (directory: string): Promise<readonly Gitignore[]> => {
    const path = Path.join(directory, '.gitignore');
    return (await isPresent(path))
        ? [{ directory, rules: ignore({ ignorecase: false }).add(await readFile(path, 'utf8')) }]
        : [];
};

/**
 * The `.gitignore` files that apply to the package: each one from the workspace root down to it.
 *
 * @param root - the workspace root
 * @param cwd - the package directory
 * @returns each `.gitignore`'s directory and rules
 */
const gitignores = async (root: string, cwd: string): Promise<readonly Gitignore[]> => {
    const segments = Path.relative(root, cwd)
        .split(Path.sep)
        .filter(segment => segment !== '');
    const directories = [
        root,
        ...segments.map((_segment, index) => Path.join(root, ...segments.slice(0, index + 1))),
    ];
    const found = await Promise.all(directories.map(async directory => readGitignore(directory)));
    return found.flat();
};

/**
 * Whether Git ignores a path. As in Git, the deepest `.gitignore` with a rule that matches it
 * decides, so a nested `.gitignore` can re-include (`!keep`) what one above ignores
 * (https://git-scm.com/docs/gitignore#_pattern_format).
 *
 * @param files - `.gitignore` files, shallowest first
 * @param path - absolute path inside each of their directories
 * @param isDirectory - directory patterns (`dist/`) only match directories
 * @returns true if ignored
 */
const isIgnored = (files: readonly Gitignore[], path: string, isDirectory: boolean): boolean => {
    let isIgnoredPath = false;
    for (const { directory, rules } of files) {
        const relative = Path.relative(directory, path).replaceAll(Path.sep, '/');
        const result = rules.test(isDirectory ? `${relative}/` : relative);
        if (result.ignored) {
            isIgnoredPath = true;
        } else if (result.unignored) {
            isIgnoredPath = false;
        }
    }
    return isIgnoredPath;
};

/**
 * Whether Git sees anything in a directory: it doesn't track an empty one, nor one whose files are all ignored, such as
 * by a `.gitignore` of its own.
 *
 * @param directory - absolute path of a directory that isn't ignored itself
 * @param gitignoresAbove - `.gitignore` files above it, shallowest first
 * @returns true if any file in it isn't ignored
 */
const hasFiles = async (
    directory: string,
    gitignoresAbove: readonly Gitignore[]
): Promise<boolean> => {
    const rules = [...gitignoresAbove, ...(await readGitignore(directory))];
    const entries = await readdir(directory, { withFileTypes: true });
    for (const entry of entries) {
        const path = Path.join(directory, entry.name);
        if (
            !isIgnored(rules, path, entry.isDirectory()) &&
            (!entry.isDirectory() || (await hasFiles(path, rules)))
        ) {
            return true;
        }
    }
    return false;
};

/**
 * Checks every top-level path of the package that Git doesn't ignore, and that npm and pnpm can pack,
 * is either published or known not to be, so a new one (like `data/`) can't be left out of `files`
 * by accident, and nothing known not to be published is.
 *
 * @param params - the package, what it publishes and what it never does, and the workspace root
 * @param params.cwd - the package directory
 * @param params.files - the paths in the tarball
 * @param params.notPublished - top-level paths that are never published
 * @param params.root - the workspace root
 * @returns each problem found
 */
export const publishedFilesProblems = async ({
    cwd,
    files,
    notPublished,
    root,
}: {
    cwd: string;
    files: readonly string[];
    notPublished: ReadonlySet<string>;
    root: string;
}): Promise<string[]> => {
    const published = new Set(files.map(file => file.split('/', 1)[0]));
    const [rules, entries] = await Promise.all([
        gitignores(root, cwd),
        readdir(cwd, { withFileTypes: true }),
    ]);
    const problems: string[] = [];
    for (const entry of entries) {
        const path = Path.join(cwd, entry.name);
        if (neverPacked.has(entry.name) || isIgnored(rules, path, entry.isDirectory())) {
            continue;
        }
        if (published.has(entry.name) && notPublished.has(entry.name)) {
            problems.push(
                `files: "${entry.name}" is published, but should never be. Remove it from "files" in package.json.`
            );
        } else if (
            !published.has(entry.name) &&
            !notPublished.has(entry.name) &&
            (!entry.isDirectory() || (await hasFiles(path, rules)))
        ) {
            problems.push(
                `files: "${entry.name}" is not published. Add it to "files" in package.json, or if it should never be published, to the paths not published (--not-published).`
            );
        }
    }
    // By UTF-16 code unit, so the order doesn't depend on the locale
    return problems.toSorted((a, b) => Number(a > b) - Number(a < b));
};
