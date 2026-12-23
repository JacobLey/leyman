import type { ManifestEntry } from 'generated-signature';
import type { NormalizedParams, PopulationResponse } from './lib/types.js';
import { areUint8ArraysEqual, stringToUint8Array, uint8ArrayToString } from 'uint8array-extras';
import { contentHash } from 'generated-signature';
import { describeDifference } from './difference.js';
import { PopulateFilesCheckError } from './lib/errors.js';
import { safeLoadFile } from './loader.js';
import { assertOwnedByManifest } from './manifest.js';
import { signContent } from './sign-content.js';
import { changeFiles } from './write-files.js';

/**
 * @import { PopulateFilesOwnershipError } from './lib/errors.js'
 */

/**
 * What a call does to a file: its result, and the content to write when it is updated (none when it is removed).
 */
export interface PopulationPlan {
    readonly response: PopulationResponse;
    readonly content: Uint8Array | null;
    /**
     * Where an existing file first differs from `content`, for a `check` failure to say how it changed.
     */
    readonly difference?: string;
}

/**
 * Decide whether a file is written, without writing it, checking that an existing file is owned: by its signature
 * when signed, or else by its manifest entry, when there is a manifest.
 *
 * @param params - normalized file params
 * @param params.force - overwrite files that aren't owned
 * @param manifest - with a manifest, the file's entry in it (if any), to check ownership against
 * @returns the file's result, and its content
 * @rejects {PopulateFilesOwnershipError} if the existing file may not be overwritten
 */
export const planFile = async (
    params: NormalizedParams & { readonly force: boolean },
    manifest: { entry: ManifestEntry | undefined } | null = null
): Promise<PopulationPlan> => {
    const { filePath } = params;
    const rawFile = await safeLoadFile(filePath);
    const content = params.signed
        ? stringToUint8Array(
              signContent({
                  filePath,
                  generated: params.content,
                  existing: rawFile && uint8ArrayToString(rawFile),
                  force: params.force,
              })
          )
        : params.content;

    if (rawFile === null) {
        return { response: { filePath, reason: 'file-not-exist', updated: true }, content };
    }

    // The hash counts `\r\n` as `\n`
    const isSame = params.isLfText
        ? contentHash(rawFile) === contentHash(content)
        : areUint8ArraysEqual(rawFile, content);
    if (isSame) {
        return { response: { filePath, updated: false }, content: null };
    }

    // Signed files prove ownership with their own token, checked while signing
    if (manifest && !params.signed && !params.force) {
        assertOwnedByManifest({ filePath, existing: rawFile, entry: manifest.entry });
    }

    return {
        response: { filePath, reason: 'content-changed', updated: true },
        difference: describeDifference({ content, existing: rawFile, isLfText: params.isLfText }),
        content,
    };
};

/**
 * With `check`, fail if any plan would write or remove a file, listing them; otherwise apply the plans, unless it is a
 * dry run. Nothing is written until every file was decided, so a refusal leaves the files as they were. Files are
 * written and removed in order, and the manifest last.
 *
 * @param plans - every file of the call
 * @param options - of the call
 * @param options.check - fail instead of writing
 * @param options.isDefaultCheck - whether nobody asked for the check, so its failure says how to write
 * @param options.dryRun - do not write
 * @param options.firstOnly - with `check`, list only the first outdated file
 * @param options.manifestPath - absolute path of the manifest, or `null`
 * @rejects {PopulateFilesCheckError} with `check`, when a file is out of date
 */
export const applyPlans = async (
    plans: readonly PopulationPlan[],
    {
        check,
        isDefaultCheck,
        dryRun,
        firstOnly,
        manifestPath,
    }: {
        check: boolean;
        isDefaultCheck: boolean;
        dryRun: boolean;
        firstOnly: boolean;
        manifestPath: string | null;
    }
): Promise<void> => {
    if (check) {
        const outdated = plans.flatMap(({ response, difference }) =>
            response.updated
                ? {
                      filePath: response.filePath,
                      reason: response.reason,
                      ...(difference !== undefined && { difference }),
                  }
                : []
        );
        if (outdated.length > 0) {
            throw new PopulateFilesCheckError(firstOnly ? outdated.slice(0, 1) : outdated, {
                isDefaultCheck,
            });
        }
        return;
    }
    if (dryRun) {
        return;
    }

    const changes = plans.flatMap(({ response: { filePath, updated }, content }) =>
        updated ? { filePath, content } : []
    );
    // Stopping halfway then leaves content the manifest doesn't list yet, which the next run accepts as it is what it
    // would write. A manifest ahead of its files would have it refuse them as edited.
    await changeFiles([
        ...changes.filter(({ filePath }) => filePath !== manifestPath),
        ...changes.filter(({ filePath }) => filePath === manifestPath),
    ]);
};
