import type { AcceptedProblem } from './accept.js';
import type { FloorPackageJson } from './floor.js';
import type { PackWith } from './root.js';
import type { Profile } from './types-resolution.js';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import Path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseCwd } from 'parse-cwd';
import { acceptProblems } from './accept.js';
import { declarationProblems } from './declarations.js';
import { CheckPackageDirectoryError } from './errors.js';
import { floorProblems } from './floor.js';
import { importProblems } from './imports.js';
import { lintProblems } from './lint.js';
import { pack } from './pack.js';
import { peerProblems } from './peers.js';
import { defaultNotPublished, publishedFilesProblems } from './published-files.js';
import { readmeProblems } from './readme.js';
import { resolveRoot } from './root.js';
import { readTarball } from './tarball.js';
import { typesResolutionProblems } from './types-resolution.js';

/**
 * Options of {@link checkPackage}.
 */
export interface CheckPackageOptions {
    /**
     * The package directory.
     *
     * @default process.cwd()
     */
    readonly cwd?: string | URL;
    /**
     * The workspace root: where `.gitignore` files start to apply, and what a relative
     * `floorTsconfig` starts from. Defaults to the nearest directory with a lockfile, from the package up.
     */
    readonly root?: string | URL;
    /**
     * The package manager that packs the package. Defaults to the one the root's lockfile belongs to.
     */
    readonly packWith?: PackWith;
    /**
     * The module resolutions every entry point must work under.
     *
     * @default 'strict'
     */
    readonly profile?: Profile;
    /**
     * Top-level paths that are never published, besides {@link defaultNotPublished}.
     */
    readonly notPublished?: readonly string[];
    /**
     * The config the package's `tsconfig.json` must extend, with `{major}` for the support floor:
     * a package specifier, matched as written (`@scope/configs/tsconfig.node-{major}.json`), or a
     * path relative to the root starting with `./` or `../` (`./configs/tsconfig.node-{major}.json`).
     * Not checked by default.
     */
    readonly floorTsconfig?: string;
    /**
     * Path of `tsc`. Defaults to the nearest `node_modules/.bin/tsc`, from the package up.
     */
    readonly tsc?: string | URL;
    /**
     * Problems that are known and left as they are, each with the reason. One that isn't found fails the check.
     */
    readonly accept?: readonly AcceptedProblem[];
}

/**
 * What {@link checkPackage} found.
 */
export interface CheckPackageResult {
    /**
     * Each problem, which should fail a CI run.
     */
    readonly problems: readonly string[];
    /**
     * Publint's suggestions, each peer range exception pnpm's settings settled (`peerDependencyRules.allowedVersions`
     * or a `:peer` override) and each problem accepted, which are worth reading but don't fail anything.
     */
    readonly suggestions: readonly string[];
    /**
     * Whether the package has no entry point, so only its published files, its README, its peer ranges and publint were checked.
     */
    readonly filesOnly: boolean;
}

/**
 * The `package.json` fields that give a package code to load: an import or `require`, a command, or types.
 */
const entryPointFields = ['bin', 'exports', 'main', 'module', 'types', 'typings'] as const;

/**
 * What Node.js loads for `require('<package>')` when there is no `main` or `exports`.
 * See {@link https://nodejs.org/api/modules.html#all-together LOAD_INDEX}.
 */
const defaultIndexFiles = new Set(['index.js', 'index.json', 'index.node']);

/**
 * Whether the package has an entry point: one of {@link entryPointFields}, or an index file Node.js loads in place of
 * `main`. A package without one publishes only files read by path (configs, schemas), so there is nothing to
 * resolve types for, no declarations to compile against, and no Node.js that runs it.
 *
 * @param packageJson - its `entryPointFields`
 * @param files - the paths in the tarball
 * @returns whether it has an entry point
 */
const hasEntryPoint = (
    packageJson: Readonly<Partial<Record<(typeof entryPointFields)[number], unknown>>>,
    files: readonly string[]
): boolean =>
    entryPointFields.some(field => packageJson[field] !== undefined) ||
    files.some(file => defaultIndexFiles.has(file));

const toPath = (path: string | URL): string =>
    path instanceof URL ? fileURLToPath(path) : Path.resolve(path);

/**
 * Whether a file system error says the path doesn't exist: `ENOTDIR` when a parent in it is a file.
 *
 * @param error - thrown by the file system
 * @returns whether the path is missing
 */
const isMissing = (error: unknown): boolean =>
    error instanceof Error &&
    'code' in error &&
    (error.code === 'ENOENT' || error.code === 'ENOTDIR');

type PackageJson = FloorPackageJson & Partial<Record<(typeof entryPointFields)[number], unknown>>;

/**
 * Finds the package directory, as `parseCwd` does, and reads its `package.json`.
 *
 * @param directory - the package directory, or a file in it
 * @returns the directory, and its `package.json`
 * @rejects {CheckPackageDirectoryError} when the directory doesn't exist, or its `package.json` is missing or isn't
 * a JSON object
 * @rejects {Error} any other file system error, such as permission denied
 */
const readPackage = async (
    directory: string | URL | undefined
): Promise<{ cwd: string; packageJson: PackageJson }> => {
    let cwd: string;
    try {
        cwd = await parseCwd(directory);
    } catch (error) {
        // `parseCwd` rejects with its own message, the file system error as its cause, for a missing directory
        if (error instanceof Error && isMissing(error.cause)) {
            throw new CheckPackageDirectoryError(error.message, { cause: error });
        }
        throw error;
    }
    const path = Path.join(cwd, 'package.json');
    let text: string;
    try {
        text = await readFile(path, 'utf8');
    } catch (error) {
        if (isMissing(error)) {
            throw new CheckPackageDirectoryError(`No package.json in ${cwd}`, { cause: error });
        }
        throw error;
    }
    let packageJson: unknown;
    try {
        packageJson = JSON.parse(text);
    } catch (error) {
        throw new CheckPackageDirectoryError(
            `${path} is not valid JSON: ${(error as Error).message}`,
            { cause: error }
        );
    }
    if (typeof packageJson !== 'object' || packageJson === null || Array.isArray(packageJson)) {
        throw new CheckPackageDirectoryError(`${path} is not a JSON object`);
    }
    return { cwd, packageJson };
};

/**
 * Checks a package exactly as it would be published. Packs it with the workspace's package manager, then runs publint
 * and Are The Types Wrong on the tarball, checks that what its code imports is published or installed with it, type
 * checks its published declarations strictly, checks that npm shows its whole README, checks its support floor against `@types/node` and its runtime
 * dependencies, checks each peer range fits inside its runtime dependencies' ranges for the same peer, and checks every
 * top-level path is either published or known not to be.
 *
 * A package with no entry point (no `main`, `exports`, `bin` or types) is checked as files only:
 * publint, the published files, its README and its peer ranges, plus its runtime dependencies against
 * `engines.node` if it has one.
 *
 * @param options - the package, and how to check it
 * @returns the problems found, and publint's suggestions, the peer range exceptions and the problems accepted
 * @throws {Error} a `CheckPackageError` when the check itself can't run: the package directory or its
 * `package.json` is missing or unreadable as JSON, no workspace root or package manager, packing fails, or no `tsc`
 * for a package that publishes declarations
 */
export const checkPackage = async (
    options: CheckPackageOptions = {}
): Promise<CheckPackageResult> => {
    const { cwd, packageJson } = await readPackage(options.cwd);
    const { packWith, root } = await resolveRoot({
        cwd,
        packWith: options.packWith,
        root: options.root === undefined ? undefined : toPath(options.root),
    });
    const notPublished = new Set([...defaultNotPublished, ...(options.notPublished ?? [])]);

    const packDir = await mkdtemp(Path.join(tmpdir(), 'check-package-'));
    try {
        const tarballData = await pack({ cwd, packDir, packWith });
        const tarball = readTarball(tarballData);
        const { files } = tarball;
        const isFilesOnly = !hasEntryPoint(packageJson, files);
        const [floor, published, lint, typesResolution, declarations] = await Promise.all([
            floorProblems({
                floorTsconfig: options.floorTsconfig,
                filesOnly: isFilesOnly,
                cwd,
                packageJson,
                root,
            }),
            publishedFilesProblems({ cwd, files, notPublished, root }),
            lintProblems(tarballData),
            isFilesOnly
                ? []
                : typesResolutionProblems(
                      tarball,
                      options.profile ?? 'strict',
                      packageJson.engines?.node
                  ),
            isFilesOnly
                ? []
                : declarationProblems({
                      cwd,
                      files,
                      tsc: options.tsc === undefined ? null : toPath(options.tsc),
                  }),
        ]);
        // Read from the tarball, where `workspace:` and `catalog:` versions are the ranges npm gets
        const peers = await peerProblems({ cwd, packWith, packageJson: lint.packageJson });
        const { problems, notes } = acceptProblems(
            [
                ...floor,
                ...peers.problems,
                ...published,
                ...readmeProblems(tarball),
                ...lint.problems,
                ...typesResolution,
                ...(isFilesOnly ? [] : importProblems(tarball)),
                ...declarations,
            ],
            options.accept ?? []
        );
        return {
            problems,
            suggestions: [...lint.suggestions, ...peers.notes, ...notes],
            filesOnly: isFilesOnly,
        };
    } finally {
        await rm(packDir, { force: true, recursive: true });
    }
};
