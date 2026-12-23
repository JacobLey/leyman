import { stat } from 'node:fs/promises';
import Path from 'node:path';
import { fileURLToPath } from 'node:url';
import { inspect } from 'node:util';

export type Directory = string | URL | null | undefined;

export type ParseCwd = (cwd?: Directory | { cwd?: Directory }) => Promise<string>;

/**
 * Whether a value is a `URL`, also one of another realm or library, such as jsdom's, which `instanceof` doesn't recognize.
 *
 * @param value - any value
 * @returns true for a URL
 */
const isUrl = (value: unknown): value is URL =>
    Object.prototype.toString.call(value) === '[object URL]';

/**
 * Parse `cwd` from optional relative path or URL.
 * Resolves relative to `process.cwd()`.
 *
 * Validates that directory actually exists.
 *
 * @param cwd - path to resolve to cwd, optionally as an object { cwd: '/path...' }
 * @returns full path to cwd
 * @rejects {Error} if the directory doesn't exist
 * @rejects {TypeError} if `cwd` is something else, such as a number or an array
 * @rejects {Error} the error from `stat` for any other failure, such as permission denied
 */
export const parseCwd: ParseCwd = async (
    cwd?: Directory | { cwd?: Directory }
): Promise<string> => {
    // An array is no options object without a `cwd`: a command line parser gives one for an option passed twice
    const rawCwd =
        typeof cwd === 'object' && cwd && !isUrl(cwd) && !Array.isArray(cwd) ? cwd.cwd : cwd;

    if (rawCwd === null || rawCwd === undefined) {
        return process.cwd();
    }
    const isPath = typeof rawCwd === 'string';
    if (!isPath && !isUrl(rawCwd)) {
        throw new TypeError(`cwd must be a path or a URL, not ${inspect(rawCwd)}`);
    }
    const text = isPath ? rawCwd : rawCwd.href;

    // Through `Path.resolve` either way, so every form of one directory gives one string: a
    // directory URL ends in a slash, which `fileURLToPath` keeps and `Path.resolve` drops (except at
    // the root)
    const directory = Path.resolve(
        !isPath || text.startsWith('file://') ? fileURLToPath(text) : text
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
