import type { ManifestInputs } from 'generated-signature';
import type { Directory } from 'parse-cwd';

export type FileContent = object | string | Uint8Array;

export interface UnsignedPopulateFileParams {
    /**
     * Path of the file to write, resolved from `targetDir`.
     */
    filePath: string;
    /**
     * Strings and bytes are written as they are. Any other object is written as JSON indented by 2 spaces, with a
     * trailing newline, then formatted with the Biome or Prettier config found from `cwd`, if either is installed.
     * Rejects with a `TypeError` if it holds a value that JSON would lose, such as a `Map` or `NaN`.
     */
    content: FileContent | Promise<FileContent>;
    signed?: false;
    /**
     * Hashes of what produced the file, recorded in the manifest. Rejects with a `TypeError` without the `manifest`
     * option.
     */
    manifestInputs?: ManifestInputs;
}
/**
 * Signed with `generated-signature`, so only text content is allowed.
 */
export interface SignedPopulateFileParams {
    /**
     * Path of the file to write, resolved from `targetDir`.
     */
    filePath: string;
    /**
     * Text of the file. Its manual sections take their content from the existing file, and it is signed.
     */
    content: string | Promise<string>;
    signed: true;
    /**
     * Hashes of what produced the file, recorded in the manifest. Rejects with a `TypeError` without the `manifest`
     * option.
     */
    manifestInputs?: ManifestInputs;
}
export type PopulateFileParams = SignedPopulateFileParams | UnsignedPopulateFileParams;

export type NormalizedParams = {
    inputs?: ManifestInputs;
    /**
     * Whether `content` is text without `\r\n`, so an existing file that has them in place of its `\n` is the same: Git
     * checks files out like that on Windows (`core.autocrlf`).
     */
    isLfText: boolean;
} & (
    | {
          filePath: string;
          content: string;
          signed: true;
      }
    | {
          filePath: string;
          content: Uint8Array;
          signed: false;
      }
);

/**
 * Options of `populateFile` and `populateFiles`.
 */
export interface PopulateOptions {
    /**
     * Write nothing, and reject with `PopulateFilesCheckError` if any file would be created, changed or removed.
     * Files are only written with `false`, or outside of CI with `unsafeCheckInCi`.
     *
     * @default true, or `false` with `dryRun`
     */
    check?: boolean | null | undefined;
    /**
     * `check` in CI (as `ci-info` detects it) and write anywhere else, so what a call does depends on where it runs.
     * Rejects with a `TypeError` if `check` is given too.
     *
     * @default false
     */
    unsafeCheckInCi?: boolean | null | undefined;
    /**
     * Write nothing, but resolve to what would be written. It only fails on files that are out of date with `check: true`,
     * or in CI with `unsafeCheckInCi`.
     *
     * @default false
     */
    dryRun?: boolean | null | undefined;
    /**
     * Directory that `targetDir` and `manifest` resolve from, and where the Biome or Prettier config that formats
     * object `content` and the manifest is found from. A path must be an existing directory.
     *
     * @default process.cwd()
     */
    cwd?: Directory;
    /**
     * Directory that relative `filePath`s resolve from, itself resolved from `cwd`.
     *
     * @default `'.'`, the `cwd` itself
     */
    targetDir?: string | null | undefined;
    /**
     * Only for `populateFiles`, and a `TypeError` with `populateFile`: remove the files the previous `manifest` lists that this call doesn't write (or,
     * with `check`, fail on them). Without a `manifest`, rejects with a `TypeError` unless `unsafeCleanUnlisted`.
     *
     * @default false
     */
    clean?: boolean | null | undefined;
    /**
     * With `clean` and no `manifest`, remove every file in `targetDir` that this call doesn't write,
     * hand-written or not. `clean` otherwise needs a `manifest`.
     */
    unsafeCleanUnlisted?: boolean | null | undefined;
    /**
     * Overwrite a `signed` or manifest-tracked file even if it was edited, isn't signed or listed, or is malformed,
     * and drop orphaned and conflicted manual sections.
     *
     * @default false
     */
    force?: boolean | null | undefined;
    /**
     * Path of a manifest, resolved from `cwd`, that records every file written, with a hash for each unsigned one.
     */
    manifest?: string | null | undefined;
}
export interface NormalizedOptions {
    /**
     * `cwd`, parsed: where the formatter config is found from.
     */
    cwd: string;
    check: boolean;
    /**
     * Whether `check` is only the default, so its failure has to say how to write the files.
     */
    isDefaultCheck: boolean;
    dryRun: boolean;
    force: boolean;
    /**
     * Absolute path of the manifest, or `null` without one.
     */
    manifestPath: string | null;
}

export type NormalizedFileParams = NormalizedOptions & NormalizedParams;
export interface NormalizedFilesParams extends NormalizedOptions {
    files: NormalizedParams[];
    clean: boolean;
    targetDir: string;
}

export type PopulationResponseUpdateReason = 'content-changed' | 'file-not-exist' | 'stale-file';
/**
 * Why a signed file was not overwritten.
 */
export type OwnershipReason =
    'conflicted-section' | 'edited' | 'malformed' | 'not-owned' | 'orphaned-section';
export interface AbstractPopulationResponse {
    filePath: string;
}
export interface PopulationResponseUpdated extends AbstractPopulationResponse {
    updated: true;
    reason: PopulationResponseUpdateReason;
}
export interface PopulationResponseUnchanged extends AbstractPopulationResponse {
    updated: false;
}
export type PopulationResponse = PopulationResponseUnchanged | PopulationResponseUpdated;
