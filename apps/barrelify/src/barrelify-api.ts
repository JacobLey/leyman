import type { Directory } from 'parse-cwd';
import { parseCwd } from 'parse-cwd';
import { barrelFiles } from './lib/barrel.js';

/**
 * Programmatically invoke barrelify.
 * Similar as using CLI options.
 *
 * @param [options] - Optional
 * @param [options.cwd] - Directory to search for index files, defaults to `process.cwd()`. A file path means its parent directory
 * @param [options.dryRun] - If true, does not actually write files
 * @param [options.ignore] - Globs (relative to `cwd`) of index files to skip: they are not rewritten. Unlike `exclude`, files they match are still exported by other barrels
 * @param [options.exclude] - Globs (relative to `cwd`) of files to leave out of every barrel's exports
 * @returns Absolute paths of the barrel files that were updated (or would be, with `dryRun`)
 * @rejects {Error} `Directory not found: <path>` if `cwd` doesn't exist, if a barrel's nearest `package.json` is malformed, or if an index file starts with `// AUTO-BARREL` but has anything else on that line than ` subdirectories`
 */
export type Barrelify = (
    this: void,
    /**
     * Optional
     */
    options?: {
        /**
         * Directory to search for index files, defaults to `process.cwd()`. A file path means its parent directory
         */
        cwd?: Directory;
        /**
         * If true, does not actually write files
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
    }
) => Promise<string[]>;

export const barrelify: Barrelify = async (options = {}) =>
    barrelFiles({
        cwd: await parseCwd(options.cwd ?? null),
        dryRun: options.dryRun ?? false,
        ignore: options.ignore ?? [],
        exclude: options.exclude ?? [],
    });
