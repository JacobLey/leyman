import type { GeneratedSignatureMalformedError, VerifyResult } from 'generated-signature';
import { isUtf8 } from 'node:buffer';
import { uint8ArrayToString } from 'uint8array-extras';
import { mergeSections, sign, verify } from 'generated-signature';
import { PopulateFilesOwnershipError } from './lib/errors.js';

/**
 * Try to read the manual sections of a file, on both sides of any merge conflict.
 *
 * @param existing - file content
 * @returns what is wrong with them, or `null` if they can be merged
 */
const findMalformed = (existing: string): GeneratedSignatureMalformedError | null => {
    try {
        mergeSections({ generated: '', existing });
        return null;
    } catch (err) {
        // Merging into nothing only throws for the existing file
        return err as GeneratedSignatureMalformedError;
    }
};

const assertOwned = (filePath: string, existing: string, result: VerifyResult): void => {
    if (result.status === 'valid') {
        return;
    }
    if (result.status === 'malformed') {
        // Both sides of a merge conflict were generated, so only their manual sections matter
        const isConflict = result.error.reason === 'merge-conflict';
        const error = isConflict ? findMalformed(existing) : result.error;
        if (error === null) {
            return;
        }
        throw new PopulateFilesOwnershipError({
            filePath,
            reason: isConflict ? 'conflicted-section' : 'malformed',
            detail: error.message,
            cause: error,
        });
    }
    throw new PopulateFilesOwnershipError(
        result.status === 'invalid'
            ? { filePath, reason: 'edited', detail: 'outside of manual sections' }
            : { filePath, reason: 'not-owned', detail: 'not signed' }
    );
};

/**
 * Sign generated content, keeping the manual sections of the file it replaces.
 *
 * Refuses (unless forced) to replace a file that was not signed, or was edited outside of its
 * manual sections, since either could mean overwriting someone's work. So does one that isn't UTF-8:
 * as text, each byte that isn't becomes U+FFFD, in a manual section too.
 *
 * A signed file with merge conflicts is replaced, as long as no manual section differs between the two sides.
 *
 * @param params - generated and existing content
 * @param params.filePath - path of the file, for its comment syntax and errors
 * @param params.generated - generator output
 * @param params.existing - current bytes of the file, or `null` if there is none
 * @param params.force - overwrite files that are not ours, and drop orphaned and conflicted sections
 * @returns signed content to write
 * @throws {PopulateFilesOwnershipError} if the existing file may not be overwritten
 */
export const signContent = ({
    filePath,
    generated,
    existing: rawFile,
    force,
}: {
    filePath: string;
    generated: string;
    existing: Uint8Array | null;
    force: boolean;
}): string => {
    if (rawFile === null) {
        return sign(generated, { filePath });
    }
    const existing = uint8ArrayToString(rawFile);
    const isText = isUtf8(rawFile);

    if (!force) {
        assertOwned(filePath, existing, verify(existing));
        if (!isText) {
            throw new PopulateFilesOwnershipError({
                filePath,
                reason: 'malformed',
                detail: 'not valid UTF-8. To keep its manual sections, save it as UTF-8',
            });
        }
    }

    // When forced, an existing file whose text or markers can't be read has no edits worth keeping.
    const { text, orphans, conflicts } =
        force && !(isText && findMalformed(existing) === null)
            ? { text: generated, orphans: [], conflicts: [] }
            : mergeSections({ generated, existing });

    if (!force && conflicts.length > 0) {
        throw new PopulateFilesOwnershipError({
            filePath,
            reason: 'conflicted-section',
            detail: conflicts.join(', '),
        });
    }
    if (!force && orphans.length > 0) {
        throw new PopulateFilesOwnershipError({
            filePath,
            reason: 'orphaned-section',
            detail: orphans.join(', '),
        });
    }

    return sign(text, { filePath });
};
