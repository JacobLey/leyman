import type { ManifestInputs } from 'generated-signature';
import type {
    FileContent,
    NormalizedFileParams,
    NormalizedFilesParams,
    NormalizedOptions,
    NormalizedParams,
    PopulateFileParams,
    PopulateOptions,
} from './lib/types.js';
import Path from 'node:path';
import { isCI } from 'ci-info';
import { stringToUint8Array } from 'uint8array-extras';
import { parseCwd } from 'parse-cwd';
import { stringifyJson } from './json.js';

/**
 * @import { FormatFileError } from 'format-file'
 */

const isLfText = (text: string): boolean => !text.includes('\r\n');

/**
 * An object as JSON indented by 2 spaces with a trailing newline, which is readable and the same on every machine, and
 * then formatted by the project's formatter, if one is installed.
 *
 * @param content - object
 * @param file - file it is for
 * @param file.filePath - its path. A `.json` file is formatted by its name, as a `package.json` has a layout of its own
 * @param file.cwd - directory the project's formatter config is found from
 * @returns text to write
 * @rejects {TypeError} if JSON would lose part of the content
 * @rejects {FormatFileError} if the formatter fails on the JSON
 */
const formatJson = async (
    content: object,
    { filePath, cwd }: { readonly filePath: string; readonly cwd: string }
): Promise<string> => {
    const json = stringifyJson(content, filePath);
    // Loaded only where it is used, as most content is text
    const { formatText } = await import('format-file');
    const fileName = Path.basename(filePath);
    return formatText(`${json}\n`, {
        cwd,
        ...(fileName.endsWith('.json') ? { fileName } : { ext: '.json' }),
    });
};

/**
 * Content as bytes.
 *
 * @param content - raw content
 * @param file - file it is for
 * @param file.filePath - its path
 * @param file.cwd - directory the project's formatter config is found from
 * @returns bytes to write, and whether they are text without `\r\n`
 * @rejects {TypeError} if JSON would lose part of the content
 * @rejects {FormatFileError} if the formatter fails on the JSON
 */
const parseContent = async (
    content: FileContent,
    { filePath, cwd }: { readonly filePath: string; readonly cwd: string }
): Promise<{ readonly content: Uint8Array; readonly isLfText: boolean }> => {
    if (content instanceof Uint8Array) {
        return { content, isLfText: false };
    }
    const str =
        typeof content === 'string' ? content : await formatJson(content, { filePath, cwd });

    return { content: stringToUint8Array(str), isLfText: isLfText(str) };
};

interface Directories {
    /**
     * `cwd`, parsed: where the formatter config is found from.
     */
    readonly cwd: string;
    /**
     * Directory relative file paths resolve from.
     */
    readonly targetDir: string;
}

/**
 * Load and parse a file's content. Signed content stays a string, since it is merged with the
 * existing file and signed before writing.
 *
 * @param params - raw file params
 * @param directoriesPromise - directories the params are resolved from
 * @returns normalized file params
 * @rejects {TypeError} if signed content isn't a string, or JSON would lose part of an object
 */
const normalizeParams = async (
    params: PopulateFileParams,
    directoriesPromise: Promise<Directories>
): Promise<NormalizedParams> => {
    const [{ cwd, targetDir }, content] = await Promise.all([directoriesPromise, params.content]);
    const filePath = Path.resolve(targetDir, params.filePath);
    const inputs = params.manifestInputs ? { inputs: params.manifestInputs } : {};
    if (params.signed === true) {
        if (typeof content !== 'string') {
            throw new TypeError(`Signed content must be a string: ${filePath}`);
        }
        return { filePath, content, signed: true, isLfText: isLfText(content), ...inputs };
    }
    return {
        filePath,
        ...(await parseContent(content, { filePath, cwd })),
        signed: false,
        ...inputs,
    };
};

const resolveDirectories = async (options: PopulateOptions): Promise<Directories> => {
    const cwd = await parseCwd(options.cwd);
    return { cwd, targetDir: Path.resolve(cwd, options.targetDir ?? '.') };
};

// Relative to `cwd`, like `targetDir`, so it can sit outside the target directory.
const resolveManifestPath = async (
    directoriesPromise: Promise<Directories>,
    manifest: string | null = null
): Promise<string | null> => {
    if (manifest === null) {
        return null;
    }
    const { cwd } = await directoriesPromise;
    return Path.resolve(cwd, manifest);
};

/**
 * Refuse to populate the manifest itself, which would be written twice.
 *
 * @param filePath - absolute path of a file
 * @param manifestPath - absolute path of the manifest, or `null`
 * @throws {TypeError} if they are the same
 */
const assertNotManifest = (filePath: string, manifestPath: string | null): void => {
    if (filePath === manifestPath) {
        throw new TypeError(`File is populated more than once: ${filePath} is also the manifest`);
    }
};

/**
 * Refuse `manifestInputs` that no manifest would record.
 *
 * @param inputs - of a file
 * @param filePath - absolute path of the file
 * @param manifestPath - absolute path of the manifest, or `null`
 * @throws {TypeError} if there are inputs but no manifest
 */
const assertInputsRecorded = (
    inputs: ManifestInputs | undefined,
    filePath: string,
    manifestPath: string | null
): void => {
    if (inputs && manifestPath === null) {
        throw new TypeError(
            `\`manifestInputs\` of ${filePath} are recorded in the \`manifest\`, and there is none. Pass \`manifest\`, or leave them out`
        );
    }
};

/**
 * Whether to check rather than write. Only an explicit `check: false` writes, unless `unsafeCheckInCi` leaves it to where
 * this runs. A dry run writes nothing either way, so it only checks when asked to.
 *
 * @param options - raw user options
 * @returns whether to check, and whether that is only the default
 * @throws {TypeError} if both `check` and `unsafeCheckInCi` are given
 */
const resolveCheck = ({
    check = null,
    dryRun,
    unsafeCheckInCi,
}: PopulateOptions): Pick<NormalizedOptions, 'check' | 'isDefaultCheck'> => {
    if (unsafeCheckInCi === true) {
        if (check !== null) {
            throw new TypeError(
                '`unsafeCheckInCi` does not apply with `check`, which already says whether to check'
            );
        }
        return { check: isCI, isDefaultCheck: false };
    }
    return { check: check ?? dryRun !== true, isDefaultCheck: check === null };
};
const isDryRun = (dryRun?: boolean | null): boolean => dryRun === true;

/**
 * Normalize and standardize user input for populating a single file.
 *
 * @param params - file path and (possibly async) content
 * @param options - raw user options
 * @returns resolved file path, content bytes, and flags
 * @rejects {TypeError} if signed content isn't a string, JSON would lose part of an object, the file is the manifest, it
 *   has `manifestInputs` but no manifest, `clean` or `unsafeCleanUnlisted` is given, or both `check` and
 *   `unsafeCheckInCi` are
 */
export const normalizeFileParams = async (
    params: PopulateFileParams,
    options: PopulateOptions = {}
): Promise<NormalizedFileParams> => {
    const checkOptions = resolveCheck(options);
    if (options.clean === true || options.unsafeCleanUnlisted === true) {
        throw new TypeError(
            `\`${options.clean === true ? 'clean' : 'unsafeCleanUnlisted'}\` is only for \`populateFiles\`, which knows every file to keep. \`populateFile\` removes nothing, so leave it out`
        );
    }
    const directoriesPromise = resolveDirectories(options);
    const [{ cwd }, normalized, manifestPath] = await Promise.all([
        directoriesPromise,
        normalizeParams(params, directoriesPromise),
        resolveManifestPath(directoriesPromise, options.manifest),
    ]);
    assertNotManifest(normalized.filePath, manifestPath);
    assertInputsRecorded(normalized.inputs, normalized.filePath, manifestPath);
    return {
        ...normalized,
        cwd,
        ...checkOptions,
        dryRun: isDryRun(options.dryRun),
        force: options.force ?? false,
        manifestPath,
    };
};

/**
 * Whether `clean` removes every file in the target directory that isn't written. Without a
 * manifest nothing tells a generated file from a hand-written one (or `.git`), so that only
 * happens when asked for by name.
 *
 * @param options - raw user options
 * @returns whether to clean, and what
 * @throws {TypeError} if `clean` has no `manifest` and no `unsafeCleanUnlisted`, or
 *   `unsafeCleanUnlisted` is passed without `clean` or with a `manifest`
 */
const shouldClean = ({ clean, unsafeCleanUnlisted, manifest }: PopulateOptions): boolean => {
    const hasManifest = manifest !== undefined && manifest !== null;
    if (unsafeCleanUnlisted === true) {
        if (clean !== true) {
            throw new TypeError('`unsafeCleanUnlisted` only applies with `clean: true`');
        }
        if (hasManifest) {
            throw new TypeError(
                '`unsafeCleanUnlisted` does not apply with a `manifest`, which limits `clean` to the files it lists'
            );
        }
        return true;
    }
    if (clean === true && !hasManifest) {
        throw new TypeError(
            '`clean` needs a `manifest`, to only remove the files it lists. Pass `unsafeCleanUnlisted: true` to remove every file in `targetDir` that is not written instead'
        );
    }
    return clean ?? false;
};

/**
 * Normalize and standardize user input for populating multiple files.
 *
 * @param params - list of file paths and (possibly async) contents
 * @param options - raw user options
 * @returns resolved file paths, content bytes, target dir, and flags
 * @rejects {TypeError} if signed content isn't a string, JSON would lose part of an object, a file is populated more than
 *   once (or is the manifest), or has `manifestInputs` but no manifest, or the `check` or `clean` options don't fit together (see {@link resolveCheck} and {@link shouldClean})
 */
export const normalizeFilesParams = async (
    params: readonly PopulateFileParams[],
    options: PopulateOptions = {}
): Promise<NormalizedFilesParams> => {
    const checkOptions = resolveCheck(options);
    const isClean = shouldClean(options);
    const directoriesPromise = resolveDirectories(options);
    const [{ cwd, targetDir }, files, manifestPath] = await Promise.all([
        directoriesPromise,
        Promise.all(params.map(async param => normalizeParams(param, directoriesPromise))),
        resolveManifestPath(directoriesPromise, options.manifest),
    ]);

    // Written in parallel, so the same path twice would race
    const filePaths = new Set<string>();
    for (const { filePath, inputs } of files) {
        assertNotManifest(filePath, manifestPath);
        assertInputsRecorded(inputs, filePath, manifestPath);
        if (filePaths.has(filePath)) {
            throw new TypeError(`File is populated more than once: ${filePath}`);
        }
        filePaths.add(filePath);
    }

    return {
        files,
        cwd,
        targetDir,
        manifestPath,
        ...checkOptions,
        dryRun: isDryRun(options.dryRun),
        force: options.force ?? false,
        clean: isClean,
    };
};
