import type { OwnershipReason, PopulationResponseUpdateReason } from './types.js';

interface OutdatedFile {
    readonly filePath: string;
    readonly reason: PopulationResponseUpdateReason;
    /**
     * With `content-changed`, where the file first differs from what would be written: the line, and that line in
     * both (`line 3: expected "  \"b\": 2,", found "  \"b\": 3,"`).
     */
    readonly difference?: string;
}

const formatErrorMessage = ({ filePath, reason, difference }: OutdatedFile): string => {
    const suffix = difference === undefined ? '' : ` (${difference})`;
    return `File ${filePath} not up to date. Reason: ${reason}${suffix}`;
};

const ownershipMessages = {
    'conflicted-section': 'has a merge conflict in its manual sections',
    edited: 'was edited since it was generated',
    malformed: 'has a malformed signature or manual sections',
    'not-owned': 'exists but is not marked as generated',
    'orphaned-section': 'has manual sections with content that would be removed',
} as const satisfies Record<OwnershipReason, string>;

/**
 * Base class of errors thrown by this package.
 *
 * All instances of this error will be of a subclass with a more specific failure reason.
 */
export abstract class PopulateFilesError extends Error {}

/**
 * An existing file may not be overwritten (or, with `clean`, removed) without `force`: a signed
 * file that isn't signed or doesn't verify, or an unsigned file that the `manifest` doesn't list
 * or that changed since. Either way it may hold someone's edits. `reason` says which.
 */
export class PopulateFilesOwnershipError extends PopulateFilesError {
    public readonly filePath: string;
    public readonly reason: OwnershipReason;

    public constructor({
        filePath,
        reason,
        detail,
        cause,
    }: {
        filePath: string;
        reason: OwnershipReason;
        detail?: string;
        cause?: unknown;
    }) {
        const suffix = detail === undefined ? '' : ` (${detail})`;
        const remedy =
            reason === 'conflicted-section'
                ? 'Resolve it there and try again. Passing `force` would discard what both sides wrote.'
                : 'Pass `force` to overwrite it.';
        super(`File ${filePath} ${ownershipMessages[reason]}${suffix}. ${remedy}`, { cause });
        this.name = 'PopulateFilesOwnershipError';
        this.filePath = filePath;
        this.reason = reason;
    }
}

/**
 * With `check`, files are out of date: they would be created, changed or (with `clean`) removed. When `check` wasn't
 * passed, and is only the default, the message says how to write them.
 */
export class PopulateFilesCheckError extends PopulateFilesError {
    public readonly files: readonly OutdatedFile[];

    /**
     * @param files - every file that is out of date, and why
     * @param options - how the check came about
     * @param options.isDefaultCheck - whether nobody asked for the check, so the message says how to write instead
     */
    public constructor(
        files: readonly OutdatedFile[],
        { isDefaultCheck = false }: { readonly isDefaultCheck?: boolean } = {}
    ) {
        const message = files.map(file => formatErrorMessage(file)).join(', ');
        super(isDefaultCheck ? `${message}. Pass \`check: false\` to write the changes.` : message);
        this.name = 'PopulateFilesCheckError';
        this.files = files;
    }
}
