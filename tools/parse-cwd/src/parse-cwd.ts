import { stat } from 'node:fs/promises';
import Path from 'node:path';
import { fileURLToPath } from 'node:url';

export type Directory = string | URL | null | undefined;

export type ParseCwd = (cwd?: Directory | { cwd?: Directory }) => Promise<string>;

/**
 * Parse `cwd` from optional relative path or URL.
 * Resolves relative to `process.cwd()`.
 *
 * Validates that directory actually exists.
 *
 * @param cwd - path to resolve to cwd, optionally as an object { cwd: '/path...' }
 * @returns full path to cwd
 * @rejects {Error} if the directory doesn't exist
 * @rejects {Error} the error from `stat` for any other failure, such as permission denied
 */
export const parseCwd: ParseCwd = async (
    cwd?: Directory | { cwd?: Directory }
): Promise<string> => {
    let rawCwd: Directory;

    if (typeof cwd === 'string' || cwd instanceof URL) {
        rawCwd = cwd;
    } else if (cwd) {
        rawCwd = cwd.cwd;
    }

    if (rawCwd === null || rawCwd === undefined) {
        return process.cwd();
    }

    // Through `Path.resolve` either way, so every form of one directory gives one string: a
    // directory URL ends in a slash, which `fileURLToPath` keeps and `Path.resolve` drops (except at
    // the root)
    const directory = Path.resolve(
        rawCwd instanceof URL || rawCwd.startsWith('file://') ? fileURLToPath(rawCwd) : rawCwd
    );

    try {
        const stats = await stat(directory);
        return stats.isDirectory() ? directory : Path.dirname(directory);
    } catch (err) {
        // ENOTDIR: a parent in the path is a file, so the path can't exist either
        if (
            err instanceof Error &&
            'code' in err &&
            (err.code === 'ENOENT' || err.code === 'ENOTDIR')
        ) {
            throw new Error(`Directory not found: ${directory}`, { cause: err });
        }
        // Anything else (e.g. permission denied) says nothing about whether it exists
        throw err;
    }
};
