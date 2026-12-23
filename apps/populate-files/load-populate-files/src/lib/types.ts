import type { Directory } from 'parse-cwd';

export interface RawParams {
    filePath: string;
}

export interface RawOptions {
    cwd?: Directory;
    targetDir?: string | null | undefined;
    /**
     * Write nothing, and reject with populate-files' `PopulateFilesCheckError` if any file would be created, changed or
     * removed. Files are only written with `false`, or outside of CI with `unsafeCheckInCi`.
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
    dryRun?: boolean | null | undefined;
    clean?: boolean | null | undefined;
    unsafeCleanUnlisted?: boolean | null | undefined;
    force?: boolean | null | undefined;
    manifest?: string | null | undefined;
}

export interface NormalizedParams {
    filePath: string;
    options: {
        cwd: string;
        targetDir?: string | null | undefined;
        check?: boolean | null | undefined;
        unsafeCheckInCi?: boolean | null | undefined;
        dryRun?: boolean | null | undefined;
        clean?: boolean | null | undefined;
        unsafeCleanUnlisted?: boolean | null | undefined;
        force?: boolean | null | undefined;
        manifest?: string | null | undefined;
    };
}
