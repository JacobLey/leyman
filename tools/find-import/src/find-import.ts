import type { Directory } from 'parse-cwd';
import { readFile, realpath, stat } from 'node:fs/promises';
import Path from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseCwd } from 'parse-cwd';

// Re-export for convenience
export type { Directory } from 'parse-cwd';

/**
 * Whether `target` is `parent` or a directory below it.
 * Only a `..` segment leaves `parent`, not a name that starts with `..` (e.g. `..foo`).
 *
 * @param parent - absolute directory
 * @param target - absolute directory
 * @returns true if `target` is `parent` or below it
 */
const isInside = (parent: string, target: string): boolean => {
    const relative = Path.relative(parent, target);
    return !(
        relative === '..' ||
        relative.startsWith(`..${Path.sep}`) ||
        Path.isAbsolute(relative)
    );
};

/**
 * Whether a file exists at `filePath`.
 *
 * @param filePath - absolute path
 * @returns true for a file, false if missing (or a directory)
 */
const isFile = async (filePath: string): Promise<boolean> => {
    try {
        const stats = await stat(filePath);
        return stats.isFile();
    } catch {
        return false;
    }
};

const byteOrderMark = '\u{FEFF}';

/**
 * Reads and parses a JSON file.
 *
 * Read from disk rather than imported, since the module cache would keep the first read forever:
 * a later call wouldn't see an edit, and every caller would share one mutable object. Like a JSON
 * module, a leading byte order mark is ignored.
 *
 * @param filePath - absolute path to an existing file
 * @returns the parsed JSON, a new object on every call
 */
const readJson = async (filePath: string): Promise<unknown> => {
    const text = await readFile(filePath, 'utf8');
    return JSON.parse(text.startsWith(byteOrderMark) ? text.slice(1) : text);
};

/**
 * Loads a JS or JSON file.
 *
 * JS goes through `import()`, so the ESM loader caches it: a module is evaluated once per process,
 * and every call gets the same namespace.
 *
 * @param filePath - absolute path to an existing file
 * @returns module namespace, or the parsed JSON
 * @rejects {Error} if the file fails to load
 */
const load = async (filePath: string): Promise<unknown> => {
    try {
        // A JS file as a URL, since a path may contain characters that mean something else in one
        // (e.g. `#`)
        return await (filePath.endsWith('.json')
            ? readJson(filePath)
            : import(pathToFileURL(filePath).href));
    } catch (err) {
        throw new Error(`Failed to load ${filePath}`, { cause: err });
    }
};

/**
 * Load the first instance of JS/JSON module.
 *
 * @param fileName - name(s) of file to load
 * @param [options] - optional
 * @param [options.cwd] - bottom-most directory for search. See `parse-cwd`
 * @param [options.direction] - start searching for files from subdir->parent, defaults to `up`
 * (up, default) or parent->subdir (down).
 * @param [options.startAt] - top-most directory for searches, defaults to the root of `cwd` (its drive on Windows).
 * Symbolic links are only resolved when `cwd` isn't inside it as they are given
 * @returns filePath + content pair if found, null if none found
 * @throws {Error} if a matching file exists but fails to load (e.g. invalid JSON)
 */
export const findImport = async (
    fileName: string | readonly string[],
    options: {
        cwd?: Directory;
        direction?: 'down' | 'up';
        startAt?: Directory;
    } = {}
): Promise<{
    filePath: string;
    content: unknown;
} | null> => {
    const fileNames = typeof fileName === 'string' ? [fileName] : fileName;

    let directory = await parseCwd(options);
    // eslint-disable-next-line @typescript-eslint/strict-boolean-expressions -- A missing or empty `startAt` searches up to the root
    let startAt = options.startAt ? await parseCwd(options.startAt) : Path.parse(directory).root;
    if (!isInside(startAt, directory)) {
        [directory, startAt] = await Promise.all([realpath(directory), realpath(startAt)]);
    }

    // Every directory from `cwd` up to `startAt`, none when `cwd` is outside it
    const allDirectories: string[] = [];
    while (isInside(startAt, directory)) {
        allDirectories.push(directory);

        const parentDirectory = Path.dirname(directory);
        if (parentDirectory === directory) {
            break;
        }
        directory = parentDirectory;
    }

    if (options.direction === 'down') {
        allDirectories.reverse();
    }

    for (const basePath of allDirectories) {
        for (const file of fileNames) {
            const filePath = Path.join(basePath, file);
            // Only a missing file is skipped. One that exists but fails to load throws
            if (!(await isFile(filePath))) {
                continue;
            }
            return { filePath, content: await load(filePath) };
        }
    }
    return null;
};
