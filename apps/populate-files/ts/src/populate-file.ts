import type { Dirent } from 'node:fs';
import type {
    NormalizedParams,
    PopulateFileParams,
    PopulateOptions,
    PopulationResponse,
} from './lib/lib/types.js';
import type { LoadedManifest, ManifestEntries } from './lib/manifest.js';
import type { PopulationPlan } from './lib/populate-file.js';
import { readdir } from 'node:fs/promises';
import Path from 'node:path';
import { stringToUint8Array } from 'uint8array-extras';
import { hasCode } from 'unknown-error';
import { safeLoadFile } from './lib/loader.js';
import {
    assertCleanable,
    assertOwnedByManifest,
    comparePaths,
    entryFor,
    loadManifest,
    renderManifest,
    replaceEntry,
} from './lib/manifest.js';
import { normalizeFileParams, normalizeFilesParams } from './lib/normalize.js';
import { applyPlans, planFile } from './lib/populate-file.js';
import { settleInOrder } from './lib/settle.js';

/**
 * @import { GeneratedSignatureManifestError } from 'generated-signature'
 * @import { PopulateFilesCheckError, PopulateFilesOwnershipError } from './lib/lib/errors.js'
 */

/**
 * Write one file with `check: false`. By default nothing is written, and it fails if the file would change.
 *
 * Resolves to whether the file was (or, with `dryRun`, would be) written, with an absolute `filePath`. With a
 * manifest, the file and manifest are both decided before either is written.
 *
 * @rejects {PopulateFilesCheckError} `File <path> not up to date. Reason: <reason>` (and the first differing line, for
 *   `content-changed`) with `check`, the default, when the file would be created or changed
 * @rejects {PopulateFilesOwnershipError} if a signed or manifest-tracked file can't be overwritten without losing edits (unless `force`)
 * @rejects {TypeError} if `signed` content isn't a string, JSON would lose part of an object, the file is the
 *   `manifest` or has `manifestInputs` without one, `clean` or `unsafeCleanUnlisted` is given, or both `check` and
 *   `unsafeCheckInCi` are
 * @rejects {GeneratedSignatureManifestError} if the `manifest` is invalid
 */
export type PopulateFile = (
    params: PopulateFileParams,
    options?: PopulateOptions
) => Promise<PopulationResponse>;

/**
 * Write several files in parallel with `check: false`. By default nothing is written, and it fails if any file would
 * change. Each `filePath` must be unique.
 *
 * Resolves to one result per file, then one for the manifest, then one per file removed by `clean`.
 * Every file is decided before any is written or removed, so a refusal (or, with `check`, the one `Error` listing
 * everything out of date) leaves the files as they were. So does running out of space, as each file is first written
 * beside the one it then replaces.
 *
 * @rejects {PopulateFilesCheckError} as for {@link PopulateFile}, joined with `, ` per file
 * @rejects {PopulateFilesOwnershipError} as for {@link PopulateFile}
 * @rejects {TypeError} if two files (or one and the `manifest`) resolve to the same path, `signed` content isn't a
 *   string, JSON would lose part of an object, `clean` or `manifestInputs` have no `manifest` (`clean` can do without with
 *   `unsafeCleanUnlisted`), or both `check` and `unsafeCheckInCi` are given
 * @rejects {GeneratedSignatureManifestError} if the `manifest` is invalid, or `clean` would remove a file it lists
 *   outside of both its directory and `targetDir`
 */
export type PopulateFiles = (
    params: readonly PopulateFileParams[],
    options?: PopulateOptions
) => Promise<PopulationResponse[]>;

/**
 * Plan a manifest like any other generated file. It is always ours, so never checked for edits.
 *
 * @param manifestPath - absolute path
 * @param entries - entries by absolute path
 * @param cwd - directory the project's formatter config is found from
 * @returns whether the manifest would be updated, and its content
 */
const planManifest = async (
    manifestPath: string,
    entries: ManifestEntries,
    cwd: string
): Promise<PopulationPlan> =>
    planFile({
        filePath: manifestPath,
        content: stringToUint8Array(await renderManifest(manifestPath, entries, cwd)),
        signed: false,
        isLfText: true,
        force: true,
    });

export const populateFile: PopulateFile = async (params, options) => {
    const normalized = await normalizeFileParams(params, options);
    const { manifestPath } = normalized;
    const previous = manifestPath === null ? null : await loadManifest(manifestPath);

    // Files written to the same manifest by other calls stay listed
    const entries =
        previous && (await replaceEntry(previous, normalized.filePath, entryFor(normalized)));

    const plan = await planFile(
        normalized,
        previous && { entries: previous.entries.get(normalized.filePath) }
    );
    const plans = [plan];
    if (manifestPath !== null && entries) {
        plans.push(await planManifest(manifestPath, entries, normalized.cwd));
    }

    // The file is reported before its manifest, as a check of either fails the call
    await applyPlans(plans, {
        check: normalized.check,
        isDefaultCheck: normalized.isDefaultCheck,
        dryRun: normalized.dryRun,
        firstOnly: true,
        manifestPath,
    });
    return plan.response;
};

const readdirIfExists = async (dir: string): Promise<Dirent[]> => {
    try {
        return await readdir(dir, { recursive: true, withFileTypes: true });
    } catch (err) {
        if (hasCode(err, 'ENOENT')) {
            return [];
        }
        throw err;
    }
};

/**
 * Files to remove with `clean`: only files the previous manifest lists, which are known to be
 * generated, so `clean` is safe in a directory that also holds other files. Without a manifest
 * (only with `unsafeCleanUnlisted`), every file in the target directory that this run didn't write.
 *
 * Stale files are sorted by path (see {@link comparePaths}), and ownership is checked in that
 * order, so the reported files and the first refusal don't depend on the order the file system
 * lists them in, or on which read finishes first.
 *
 * @param params - run state
 * @param params.files - files this run writes
 * @param params.targetDir - target directory
 * @param params.previous - previous manifest, or `null` without one
 * @param params.manifestPath - absolute path of the manifest, or `null`
 * @param params.force - remove stale files even if they were edited
 * @returns absolute paths of stale files, sorted
 * @rejects {PopulateFilesOwnershipError} if a stale file listed in the manifest was edited
 * @rejects {GeneratedSignatureManifestError} if one is outside of the manifest's directory and the target directory
 */
const findStalePaths = async ({
    files,
    targetDir,
    previous,
    manifestPath,
    force,
}: {
    files: readonly NormalizedParams[];
    targetDir: string;
    previous: LoadedManifest | null;
    manifestPath: string | null;
    force: boolean;
}): Promise<string[]> => {
    const generatedPaths = new Set([...files.map(f => f.filePath), manifestPath]);

    if (previous === null) {
        const entries = await readdirIfExists(targetDir);
        return entries
            .filter(e => e.isFile())
            .map(e => Path.join(e.parentPath, e.name))
            .filter(p => !generatedPaths.has(p))
            .toSorted(comparePaths);
    }

    const unwritten = previous.entries
        .entries()
        .filter(([filePath]) => !generatedPaths.has(filePath))
        .toArray()
        .toSorted(([a], [b]) => comparePaths(a, b));
    await assertCleanable(previous, {
        filePaths: unwritten.map(([filePath]) => filePath),
        targetDir,
    });
    const listed = await Promise.all(
        unwritten.map(async ([filePath, entries]) => ({
            filePath,
            entries,
            existing: await safeLoadFile(filePath),
        }))
    );
    const stale: string[] = [];
    for (const { filePath, entries, existing } of listed) {
        if (existing === null) {
            continue;
        }
        if (!force) {
            assertOwnedByManifest({ filePath, existing, entries });
        }
        stale.push(filePath);
    }
    return stale;
};

export const populateFiles: PopulateFiles = async (params, options) => {
    const { files, cwd, check, isDefaultCheck, dryRun, force, clean, targetDir, manifestPath } =
        await normalizeFilesParams(params, options);
    const previous = manifestPath === null ? null : await loadManifest(manifestPath);

    const filePlans = await settleInOrder(
        files.map(async file =>
            planFile(
                { ...file, force },
                previous && { entries: previous.entries.get(file.filePath) }
            )
        )
    );

    const stalePaths = clean
        ? await findStalePaths({ files, targetDir, previous, manifestPath, force })
        : [];

    // The manifest lists exactly this run's files, so stale ones drop out of it
    const manifestPlans =
        manifestPath === null
            ? []
            : [
                  await planManifest(
                      manifestPath,
                      new Map(files.map(file => [file.filePath, entryFor(file)])),
                      cwd
                  ),
              ];

    const plans: PopulationPlan[] = [
        ...filePlans,
        ...manifestPlans,
        ...stalePaths.map(filePath => ({
            response: { filePath, updated: true, reason: 'stale-file' } as const,
            content: null,
        })),
    ];

    await applyPlans(plans, { check, isDefaultCheck, dryRun, manifestPath, firstOnly: false });
    return plans.map(({ response }) => response);
};
