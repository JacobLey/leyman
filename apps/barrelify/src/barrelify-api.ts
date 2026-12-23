import type { Directory } from 'parse-cwd';
import { isCI } from 'ci-info';
import { parseCwd } from 'parse-cwd';
import { barrelFiles } from './lib/barrel.js';
import { BarrelifyCheckError, BarrelifyNoBarrelsError } from './lib/errors.js';

interface BarrelifyOptions {
    /**
     * Directory to search for index files, defaults to `process.cwd()`. A file path means its parent directory
     */
    cwd?: Directory;
    /**
     * Write nothing, and reject with `BarrelifyCheckError` if any barrel is out of date. Barrels are only written with
     * `false`, or outside of CI with `unsafeCheckInCi`.
     *
     * @default true, or `false` with `dryRun`
     */
    check?: boolean | undefined;
    /**
     * `check` in CI (as `ci-info` detects it) and write anywhere else, so what a call does depends on where it runs.
     * Rejects with a `TypeError` if `check` is given too.
     *
     * @default false
     */
    unsafeCheckInCi?: boolean | undefined;
    /**
     * Write nothing, but resolve to the barrels that would be written. It only fails on barrels that are out of date
     * with `check: true`, or in CI with `unsafeCheckInCi`.
     *
     * @default false
     */
    dryRun?: boolean | undefined;
    /**
     * Globs (relative to `cwd`) of index files to skip: they are not rewritten. Unlike `exclude`, files they
     * match are still exported by other barrels
     */
    ignore?: readonly string[] | undefined;
    /**
     * Globs (relative to `cwd`) of files to leave out of every barrel's exports, such as `**\/*.test.tsx`. Unlike
     * `ignore`, which skips index files (they are not rewritten), this keeps a matched file out of the barrel
     * that would export it. A matched subdirectory index file leaves that subdirectory out
     */
    exclude?: readonly string[] | undefined;
    /**
     * Resolve to an empty array when there is no barrel, rather than reject, for a script that runs in every package.
     * `unsafe` because a wrong `cwd` or `ignore` then passes too
     *
     * @default false
     */
    unsafeAllowNone?: boolean | undefined;
}

/**
 * Programmatically invoke barrelify, with the same options as the CLI.
 *
 * Barrel files are only written with `check: false`. By default nothing is written, and it fails if any is out of date.
 *
 * @param [options] - Optional
 * @returns Absolute paths of the barrel files that were updated (or would be, with `dryRun`)
 * @rejects {BarrelifyCheckError} with `check`, the default, if any barrel is out of date
 * @rejects {BarrelifyNoBarrelsError} if there is no barrel, unless `unsafeAllowNone`
 * @rejects {TypeError} if both `check` and `unsafeCheckInCi` are given
 * @rejects {Error} `Directory not found: <path>` if `cwd` doesn't exist, if a barrel's nearest `package.json` is malformed, if an index file has a marker that isn't exact, or isn't its first line, or if a barrel has a line that barrelify doesn't write
 */
export type Barrelify = (this: void, options?: BarrelifyOptions) => Promise<string[]>;

/**
 * Whether to check rather than write. Only an explicit `check: false` writes, unless `unsafeCheckInCi` leaves it to where
 * this runs. A dry run writes nothing either way, so it only checks when asked to.
 *
 * @param options - raw user options
 * @returns whether to check
 * @throws {TypeError} if both `check` and `unsafeCheckInCi` are given
 */
const shouldCheck = ({ check, dryRun = false, unsafeCheckInCi }: BarrelifyOptions): boolean => {
    if (unsafeCheckInCi === true) {
        if (check !== undefined) {
            throw new TypeError(
                '`unsafeCheckInCi` does not apply with `check`, which already says whether to check'
            );
        }
        return isCI;
    }
    return check ?? !dryRun;
};

export const barrelify: Barrelify = async (options = {}) => {
    const isCheck = shouldCheck(options);
    const cwd = await parseCwd(options.cwd ?? null);
    const { barrelCount, updated } = await barrelFiles({
        cwd,
        dryRun: isCheck || (options.dryRun ?? false),
        ignore: options.ignore ?? [],
        exclude: options.exclude ?? [],
    });
    if (barrelCount === 0 && options.unsafeAllowNone !== true) {
        throw new BarrelifyNoBarrelsError(cwd);
    }
    if (isCheck && updated.length > 0) {
        throw new BarrelifyCheckError(updated, {
            isDefaultCheck: options.check === undefined && options.unsafeCheckInCi !== true,
        });
    }
    return updated;
};
