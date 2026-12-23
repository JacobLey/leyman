import type { Document } from 'yaml';
import { lstat, readFile, readlink } from 'node:fs/promises';
import Path from 'node:path';
import { glob } from 'tinyglobby';
import { parseDocument } from 'yaml';
import { AuditError } from './errors.js';

type Dependencies = Readonly<Record<string, string>>;

/**
 * The fields of a `package.json` the checks read.
 */
export interface PackageJson {
    readonly name?: string;
    readonly private?: boolean;
    readonly engines?: { readonly node?: string };
    readonly scripts?: Dependencies;
    readonly dependencies?: Dependencies;
    readonly devDependencies?: Dependencies;
    readonly workspaces?: readonly string[] | { readonly packages?: readonly string[] };
    readonly c8?: unknown;
    readonly pnpm?: Readonly<Record<string, unknown>>;
}

/**
 * A package of the workspace.
 */
export interface WorkspacePackage {
    /**
     * Its directory, relative to the workspace root, `.` for the root itself.
     */
    readonly dir: string;
    readonly packageJson: PackageJson;
}

/**
 * The files of a repository the checks read, loaded once.
 */
export interface Workspace {
    /**
     * Absolute path of the repository root.
     */
    readonly root: string;
    readonly packageJson: PackageJson;
    /**
     * Each package the workspace lists, or the root package alone in a repository of one.
     */
    readonly packages: readonly WorkspacePackage[];
    /**
     * `pnpm-workspace.yaml`, with its comments.
     */
    readonly pnpmWorkspace: Document | undefined;
    /**
     * Reads a file relative to the root.
     *
     * @param path - relative to the root
     * @returns its text, or `undefined` if there is none
     */
    readonly read: (path: string) => Promise<string | undefined>;
    /**
     * Reads a JSON (or JSONC) file relative to the root.
     *
     * @param path - relative to the root
     * @returns its value, or `undefined` if there is none
     * @rejects {AuditError} when it isn't valid JSON
     */
    readonly readJson: (path: string) => Promise<unknown>;
    /**
     * Reads a JSON (or JSONC) file that holds an object, relative to the root.
     *
     * @param path - relative to the root
     * @returns the object, its fields unchecked, or `undefined` if there is no file
     * @rejects {AuditError} when it isn't valid JSON, or not an object
     */
    readonly readObject: <T extends object>(path: string) => Promise<T | undefined>;
    /**
     * Reads a YAML file relative to the root, with its comments.
     *
     * @param path - relative to the root
     * @returns its document, whose `toJS()` won't throw, or `undefined` if there is none
     * @rejects {AuditError} when it isn't valid YAML
     */
    readonly readYaml: (path: string) => Promise<Document | undefined>;
    /**
     * Lists files relative to the root, leaving out installs and build output.
     *
     * @param patterns - globs relative to the root
     * @returns matching paths, sorted
     */
    readonly glob: (patterns: readonly string[]) => Promise<string[]>;
    /**
     * Where a symbolic link points.
     *
     * @param path - relative to the root
     * @returns its target, or `undefined` if the path is missing or not a link
     */
    readonly linkTarget: (path: string) => Promise<string | undefined>;
}

/**
 * Paths no check reads: installs, build and test output, and caches.
 */
export const ignoredPaths = [
    '**/node_modules/**',
    '**/dist/**',
    '**/dist-test/**',
    '**/coverage/**',
    '**/.nx/**',
    '**/.coverage/**',
] as const;

const commentOrString = /"(?:[^"\\]|\\.)*"|\/\/[^\n]*|\/\*.*?\*\//gsv;

/**
 * Parses JSON with comments and trailing commas, as `tsconfig.json` and `biome.jsonc` allow.
 *
 * @param text - the file's contents
 * @returns the parsed value
 */
export const parseJsonc = (text: string): unknown =>
    JSON.parse(
        text
            .replaceAll(commentOrString, match => (match.startsWith('"') ? match : ''))
            .replaceAll(/,(?=\s*[\]\}])/gv, '')
    );

const isMissing = (error: unknown): boolean => (error as { code?: unknown }).code === 'ENOENT';

const isBelowFile = (error: unknown): boolean => (error as { code?: unknown }).code === 'ENOTDIR';

/**
 * Checks a setting that lists the workspace's packages.
 *
 * @param value - what the file sets, unchecked
 * @param where - the file and setting, for the error
 * @returns what it lists
 * @throws {AuditError} when it isn't a list of strings
 */
const globsIn = (value: unknown, where: string): readonly string[] => {
    if (!Array.isArray(value) || value.some(pattern => typeof pattern !== 'string')) {
        throw new AuditError(`${where} must be a list of globs`);
    }
    return value as readonly string[];
};

const workspacePatterns = (
    packageJson: PackageJson,
    pnpmWorkspace: Document | undefined
): readonly string[] => {
    const fromPnpm = pnpmWorkspace?.toJS() as { packages?: unknown } | null | undefined;
    if (fromPnpm?.packages !== undefined) {
        return globsIn(fromPnpm.packages, 'pnpm-workspace.yaml: packages');
    }
    const { workspaces } = packageJson;
    const listed = Array.isArray(workspaces)
        ? workspaces
        : (workspaces as { readonly packages?: unknown } | undefined)?.packages;
    return globsIn(listed ?? [], 'package.json: workspaces');
};

/**
 * Loads the files of the repository at `root` that the checks read.
 *
 * @param root - absolute path of the repository root
 * @returns its packages and settings, and functions to read its other files
 * @rejects {AuditError} when `root` has no `package.json`, or it, a package's or `pnpm-workspace.yaml` is malformed
 */
export const readWorkspace = async (root: string): Promise<Workspace> => {
    const read = async (path: string): Promise<string | undefined> => {
        try {
            return await readFile(Path.join(root, path), 'utf8');
        } catch (error) {
            if (isMissing(error) || isBelowFile(error)) {
                return undefined;
            }
            throw error;
        }
    };
    const readJson = async (path: string): Promise<unknown> => {
        const text = await read(path);
        if (text === undefined) {
            return undefined;
        }
        try {
            return parseJsonc(text);
        } catch (error) {
            throw new AuditError(`${path} is not valid JSON`, { cause: error });
        }
    };
    const readObject = async <T extends object>(path: string): Promise<T | undefined> => {
        const value = await readJson(path);
        if (value === undefined) {
            return undefined;
        }
        if (typeof value !== 'object' || value === null || Array.isArray(value)) {
            throw new AuditError(`${path} must be an object`);
        }
        return value as T;
    };
    const readYaml = async (path: string): Promise<Document | undefined> => {
        const text = await read(path);
        if (text === undefined) {
            return undefined;
        }
        const document = parseDocument(text);
        try {
            // Syntax errors are collected, but an alias to an unknown anchor only throws once read
            const [error] = document.errors;
            if (error !== undefined) {
                throw error;
            }
            document.toJS();
        } catch (error) {
            throw new AuditError(`${path} is not valid YAML`, { cause: error });
        }
        return document;
    };
    const globFiles = async (patterns: readonly string[]): Promise<string[]> => {
        const files = await glob([...patterns], {
            cwd: root,
            dot: true,
            ignore: [...ignoredPaths],
        });
        return files.toSorted((a, b) => a.localeCompare(b));
    };
    const linkTarget = async (path: string): Promise<string | undefined> => {
        try {
            const stats = await lstat(Path.join(root, path));
            return stats.isSymbolicLink() ? await readlink(Path.join(root, path)) : undefined;
        } catch (error) {
            if (isMissing(error)) {
                return undefined;
            }
            throw error;
        }
    };

    const packageJson = await readObject<PackageJson>('package.json');
    if (packageJson === undefined) {
        throw new AuditError(`No package.json in ${root}: run the audit from a repository's root`);
    }
    const pnpmWorkspace = await readYaml('pnpm-workspace.yaml');

    const patterns = workspacePatterns(packageJson, pnpmWorkspace);
    // A negated pattern stays negated: `!dir` becomes `!dir/package.json`
    const manifests = await globFiles(patterns.map(pattern => `${pattern}/package.json`));
    const packages = await Promise.all(
        manifests.map(async manifest => {
            const dir = Path.posix.dirname(manifest);
            return { dir, packageJson: (await readObject<PackageJson>(manifest))! };
        })
    );

    return {
        root,
        packageJson,
        pnpmWorkspace,
        read,
        readJson,
        readObject,
        readYaml,
        linkTarget,
        packages: packages.length === 0 ? [{ dir: '.', packageJson }] : packages,
        glob: globFiles,
    };
};
