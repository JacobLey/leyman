import type { Manifest, ManifestEntry } from 'generated-signature';
import type { NormalizedParams } from './lib/types.js';
import { realpath } from 'node:fs/promises';
import Path from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { uint8ArrayToString } from 'uint8array-extras';
import {
    contentHash,
    GeneratedSignatureManifestError,
    parseManifestSides,
    serializeManifest,
    verifyManifestEntry,
} from 'generated-signature';
import { hasCode } from 'unknown-error';
import { PopulateFilesOwnershipError } from './lib/errors.js';
import { safeLoadFile } from './loader.js';
import { settleInOrder } from './settle.js';

/**
 * Manifest entries by absolute file path.
 */
export type ManifestEntries = ReadonlyMap<string, ManifestEntry>;

/**
 * A manifest as it was read.
 */
export interface LoadedManifest {
    readonly manifestPath: string;
    /**
     * The different entries of each file, by absolute path: one, or two when the sides of a merge conflict in the
     * manifest both list the file, but not the same.
     */
    readonly entries: ReadonlyMap<string, readonly ManifestEntry[]>;
    /**
     * Absolute paths of the files that a side lists differently than the other, or that only one side lists.
     */
    readonly conflicted: ReadonlySet<string>;
    /**
     * The path each entry is listed by in the manifest, by absolute file path.
     */
    readonly listedAs: ReadonlyMap<string, string>;
}

const slashed = (filePath: string): string => filePath.replaceAll(Path.sep, '/');

/**
 * Compare distinct paths by UTF-16 code unit, with `/` separators on every platform: the order a
 * manifest lists them in, so files are visited (and reported) in an order that doesn't depend on
 * how they were found.
 *
 * @param a - path
 * @param b - another path
 * @returns negative or positive
 */
export const comparePaths = (a: string, b: string): number =>
    // eslint-disable-next-line sonarjs/strings-comparison -- code unit order is the point, not a locale's
    slashed(a) < slashed(b) ? -1 : 1;

/**
 * Resolve the paths of a manifest's entries.
 *
 * @param files - entries by path relative to the manifest's directory
 * @param manifestPath - absolute path of the manifest
 * @returns each entry with the path it is listed by, by absolute file path
 * @throws {GeneratedSignatureManifestError} if two paths are the same file
 */
const resolveEntries = (
    files: Manifest['files'],
    manifestPath: string
): ReadonlyMap<string, { readonly relative: string; readonly entry: ManifestEntry }> => {
    const dir = Path.dirname(manifestPath);
    const resolved = new Map<string, { relative: string; entry: ManifestEntry }>();
    // Sorted, so the error names the same pair whatever order the manifest holds them in
    const sorted = Object.entries(files).toSorted(([a], [b]) => comparePaths(a, b));
    for (const [relative, entry] of sorted) {
        const filePath = Path.resolve(dir, relative);
        const other = resolved.get(filePath);
        if (other) {
            throw new GeneratedSignatureManifestError(
                `${manifestPath} lists ${other.relative} and ${relative}, which are the same file`
            );
        }
        resolved.set(filePath, { relative, entry });
    }
    return resolved;
};

/**
 * Read a manifest, if it exists.
 *
 * Paths are kept exactly as listed, with no Unicode normalization. Two listed paths that resolve
 * to the same file (like `a.json` and `./a.json`) are an error rather than one silently winning:
 * populate-files never writes them, so the manifest was edited by hand.
 *
 * A manifest with merge conflicts lists what either side does.
 *
 * @param manifestPath - absolute path of the manifest
 * @returns the manifest, without entries if there is none yet
 * @rejects {GeneratedSignatureManifestError} if the manifest is invalid, or lists a file twice
 */
export const loadManifest = async (manifestPath: string): Promise<LoadedManifest> => {
    const raw = await safeLoadFile(manifestPath);
    if (raw === null) {
        return { manifestPath, entries: new Map(), conflicted: new Set(), listedAs: new Map() };
    }
    const entries = new Map<string, readonly ManifestEntry[]>();
    const listedAs = new Map<string, string>();
    const sides = parseManifestSides(uint8ArrayToString(raw)).map(({ files }) =>
        resolveEntries(files, manifestPath)
    );
    for (const resolved of sides) {
        for (const [filePath, { relative, entry }] of resolved) {
            const others = entries.get(filePath) ?? [];
            if (others.every(other => !isDeepStrictEqual(other, entry))) {
                entries.set(filePath, [...others, entry]);
            }
            listedAs.set(filePath, listedAs.get(filePath) ?? relative);
        }
    }
    const isConflicted = (filePath: string): boolean =>
        entries.get(filePath)!.length > 1 || sides.some(side => !side.has(filePath));
    const conflicted = new Set(entries.keys().filter(isConflicted));
    return { manifestPath, entries, conflicted, listedAs };
};

const realpathIfExists = async (path: string): Promise<string | null> => {
    try {
        return await realpath(path);
    } catch (err) {
        if (hasCode(err, 'ENOENT')) {
            return null;
        }
        throw err;
    }
};

const isInside = (path: string, directory: string): boolean => {
    const relative = Path.relative(directory, path);
    // On Windows it is absolute when they are on different drives
    return relative !== '..' && !relative.startsWith(`..${Path.sep}`) && !Path.isAbsolute(relative);
};

/**
 * Refuse to clean when the manifest lists a file outside of its own directory and the target directory, by its path or
 * through a link to a directory. A manifest is a file that a merge or a pull request can change, so it can't be what
 * allows removing any file the user can write.
 *
 * Whether the file exists makes no difference, so the same manifest fails on every machine.
 *
 * @param manifest - previous manifest
 * @param params - which files, and the target directory
 * @param params.filePaths - absolute paths of the listed files that `clean` would remove, in the order to check them
 * @param params.targetDir - absolute path
 * @rejects {GeneratedSignatureManifestError} for the first file outside, naming its entry
 */
export const assertCleanable = async (
    { manifestPath, listedAs }: LoadedManifest,
    { filePaths, targetDir }: { readonly filePaths: readonly string[]; readonly targetDir: string }
): Promise<void> => {
    const directories = [Path.dirname(manifestPath), targetDir];
    const realDirectories = await Promise.all(
        directories.map(async directory => realpathIfExists(directory))
    );
    for (const filePath of filePaths) {
        const parent = await realpathIfExists(Path.dirname(filePath));
        const isListedInside = directories.some(directory => isInside(filePath, directory));
        // A file in a directory that doesn't exist leads nowhere
        const isReallyInside =
            parent === null ||
            realDirectories.some(directory => directory !== null && isInside(parent, directory));
        if (!isListedInside || !isReallyInside) {
            throw new GeneratedSignatureManifestError(
                `${manifestPath} lists ${listedAs.get(filePath)!}, which \`clean\` would remove, though it is outside of both the manifest's directory and \`targetDir\`. Remove the entry, and the file too if it was generated`
            );
        }
    }
};

/**
 * The manifest entry recording a file this run writes.
 *
 * @param params - normalized file params
 * @returns entry: signed files are checked by their own token, others by hash
 */
export const entryFor = (params: NormalizedParams): ManifestEntry => {
    const inputs = params.inputs ? { inputs: params.inputs } : {};
    return params.signed
        ? { signature: 'inline', ...inputs }
        : { hash: contentHash(params.content), ...inputs };
};

/**
 * Whether the sides of a merge conflict list a file with different hashes. It then holds what Git made of the two
 * versions, which may match neither hash. It is generated on both sides, so it is the generator's to write again.
 *
 * Git can also put an unchanged entry in the conflict of the one beside it. An edit made by hand to that file can't be
 * told apart, and is overwritten too.
 *
 * @param entries - the file's different entries
 * @returns true if so
 */
const hasDifferentHashes = (entries: readonly ManifestEntry[]): boolean => {
    const hashes = new Set(entries.flatMap(entry => ('hash' in entry ? entry.hash : [])));
    return hashes.size > 1;
};

/**
 * Refuse to replace (or delete) an unsigned file that the manifest doesn't say is ours, unchanged.
 * Signed files are checked by their own token instead.
 *
 * @param params - file to check
 * @param params.filePath - absolute path
 * @param params.existing - current content
 * @param params.entries - the file's different entries in the previous manifest, if any
 * @throws {PopulateFilesOwnershipError} if the file is not listed, or was edited
 */
export const assertOwnedByManifest = ({
    filePath,
    existing,
    entries,
}: {
    readonly filePath: string;
    readonly existing: Uint8Array;
    readonly entries: readonly ManifestEntry[] | undefined;
}): void => {
    if (!entries) {
        throw new PopulateFilesOwnershipError({
            filePath,
            reason: 'not-owned',
            detail: 'not listed in the manifest',
        });
    }
    if (
        !hasDifferentHashes(entries) &&
        entries.every(entry => verifyManifestEntry(existing, entry).status !== 'valid')
    ) {
        throw new PopulateFilesOwnershipError({ filePath, reason: 'edited' });
    }
};

/**
 * The entry to keep for a file that the sides of a merge conflict don't list the same, when a call writes another file.
 *
 * It has no inputs, since Git may have mixed those of both sides: a generator that compares them then sees that the file
 * is out of date. A file listed with different hashes is recorded as it is now, so that the call that writes it again
 * doesn't take it for edited. Any other file that was edited is still refused.
 *
 * @param filePath - absolute path
 * @param entries - the file's different entries
 * @returns its entry, or `null` if the file is gone
 */
const mergeEntries = async (
    filePath: string,
    entries: readonly ManifestEntry[]
): Promise<ManifestEntry | null> => {
    const existing = await safeLoadFile(filePath);
    if (existing === null) {
        return null;
    }
    if (hasDifferentHashes(entries)) {
        return { hash: contentHash(existing) };
    }
    const matching = entries.find(entry => verifyManifestEntry(existing, entry).status === 'valid');
    const { inputs, ...entry } = matching ?? entries[0]!;
    return entry;
};

/**
 * The entries of a manifest with one file's replaced, to keep those of files written by other calls. Only entries in a
 * merge conflict change (see {@link mergeEntries}).
 *
 * @param manifest - previous manifest
 * @param manifest.entries - its entries
 * @param manifest.conflicted - which of them are in a merge conflict
 * @param filePath - absolute path of the file
 * @param entry - its new entry
 * @returns entries by absolute path
 */
export const replaceEntry = async (
    { entries, conflicted }: LoadedManifest,
    filePath: string,
    entry: ManifestEntry
): Promise<ManifestEntries> => {
    const kept = await settleInOrder(
        entries
            .entries()
            .filter(([otherPath]) => otherPath !== filePath)
            .map(
                async ([otherPath, others]): Promise<[string, ManifestEntry | null]> => [
                    otherPath,
                    conflicted.has(otherPath) ? await mergeEntries(otherPath, others) : others[0]!,
                ]
            )
            .toArray()
    );
    const replaced = new Map<string, ManifestEntry>([[filePath, entry]]);
    for (const [otherPath, other] of kept) {
        if (other) {
            replaced.set(otherPath, other);
        }
    }
    return replaced;
};

/**
 * Render the manifest for a set of entries.
 *
 * @param manifestPath - absolute path of the manifest
 * @param entries - entries by absolute path
 * @param cwd - directory the project's formatter config is found from
 * @returns formatted manifest content
 */
export const renderManifest = async (
    manifestPath: string,
    entries: ManifestEntries,
    cwd: string
): Promise<string> => {
    const dir = Path.dirname(manifestPath);
    const files = Object.fromEntries(
        entries.entries().map(([filePath, entry]) => [slashed(Path.relative(dir, filePath)), entry])
    );
    // Loaded only where it is used, as most calls have no manifest
    const { formatText } = await import('format-file');
    return formatText(serializeManifest(files), { ext: '.json', cwd });
};
