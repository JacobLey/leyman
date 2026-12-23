import type { PopulateFileParams } from 'populate-files';
import { access } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { defaultImport } from 'default-import';
import { hasCode } from 'unknown-error';
import { LoadPopulateFilesError } from './errors.js';
import { entryFields, populateFileParamValidator } from './lib/populate-files-validator.js';

/**
 * One line of the error message, e.g. `- [1].filePath: must be string`.
 *
 * @param path - keys to the invalid value, array indices as numbers
 * @param message - what is wrong with it
 * @returns the problem, at its path
 */
const formatIssue = (path: readonly PropertyKey[], message: string): string => {
    const at = path
        .map(key => (typeof key === 'number' ? `[${key}]` : `.${String(key)}`))
        .join('')
        .replace(/^\./v, '');
    return at ? `- ${at}: ${message}` : `- ${message}`;
};

/**
 * Whether a file can be found at the path.
 *
 * @param filePath - absolute path
 * @returns true when it exists
 */
const doesFileExist = async (filePath: string): Promise<boolean> => {
    try {
        await access(filePath);
        return true;
    } catch {
        return false;
    }
};

/**
 * Validates the default export of a config module, entry by entry, so each problem is reported at the entry it
 * is in.
 *
 * @param params - the default export
 * @param filePath - absolute path of the config module
 * @returns the entries
 * @throws {LoadPopulateFilesError} if it is not populate-files input
 */
const validateParams = (params: unknown, filePath: string): PopulateFileParams[] => {
    if (typeof params === 'function') {
        throw new LoadPopulateFilesError(
            `The default export of ${filePath} is a function. Export the files to populate themselves: an object, or an array of them`,
            { filePath }
        );
    }

    const isArray = Array.isArray(params);
    const entries: unknown[] = isArray ? params : [params];
    const valid: PopulateFileParams[] = [];
    const problems: string[] = [];
    for (const [index, entry] of entries.entries()) {
        const result = populateFileParamValidator.validate(entry);
        if (result.issues) {
            for (const issue of result.issues) {
                // Always keys, as set by juniper-validator
                const keys = issue.path as readonly PropertyKey[];
                const message =
                    'keyword' in issue && issue.keyword === 'additionalProperties'
                        ? `is not a field of an entry. Those are ${entryFields.join(', ')}`
                        : issue.message;
                problems.push(formatIssue(isArray ? [index, ...keys] : keys, message));
            }
        } else {
            valid.push(result.value);
        }
    }

    if (problems.length > 0) {
        throw new LoadPopulateFilesError(
            [
                `The default export of ${filePath} is not populate-files input (an object with filePath and content, or an array of them):`,
                ...problems,
            ].join('\n'),
            { filePath }
        );
    }
    return valid;
};

/**
 * Dynamically import a config module and validate its default export as populate-files input.
 *
 * @param filePath - absolute path to the config module
 * @returns list of populate-files params exported by the file
 * @rejects {LoadPopulateFilesError} if the file doesn't exist, has no default export, or its default export is not populate-files params
 * @rejects {Error} if the module fails to load, including a module it imports not being found
 */
export const loadFile = async (filePath: string): Promise<PopulateFileParams[]> => {
    let mod: Record<string, unknown>;
    try {
        // A bare absolute path is resolved as a URL: `C:\` reads as a scheme on Windows,
        // and `#` or `%` change which file it names.
        mod = (await import(pathToFileURL(filePath).href)) as Record<string, unknown>;
    } catch (err) {
        // The same code covers a module the file imports, so only blame the file when it is missing
        if (hasCode(err, 'ERR_MODULE_NOT_FOUND') && !(await doesFileExist(filePath))) {
            throw new LoadPopulateFilesError(`Config file not found: ${filePath}`, {
                cause: err,
                filePath,
            });
        }
        throw err;
    }

    if (!('default' in mod)) {
        const names = Object.keys(mod);
        throw new LoadPopulateFilesError(
            [
                `${filePath} has no default export`,
                ...(names.length > 0 ? [`, only ${names.join(', ')} by name`] : []),
                '. Export the files to populate as its default: `export default [...]`',
            ].join(''),
            { filePath }
        );
    }

    // A CommonJS module's `exports.default`, with `__esModule`, is in its `default`
    return validateParams(defaultImport(mod.default), filePath);
};
