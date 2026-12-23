import type { IsGitignored } from './gitignore.js';
import { readFile } from 'node:fs/promises';
import Path from 'node:path';
import { ExpectedError } from 'entry-script';
import { populateFile } from 'populate-files';
import { loadGitignore } from './gitignore.js';
import { findExcludedFiles, findFilesForIndex, findIndexFiles } from './glob.js';

const MARKER = '// AUTO-BARREL';
const SUBDIRECTORIES_MARKER = `${MARKER} subdirectories`;
const byteOrderMark = '\u{FEFF}';

// By UTF-16 code unit, so the order doesn't depend on the locale or the file system. The strings are distinct
// eslint-disable-next-line sonarjs/strings-comparison -- code unit order is the point, not a locale's
const compare = (a: string, b: string): number => (a < b ? -1 : 1);

/**
 * A file name as it is written between single quotes.
 *
 * @param filename - name
 * @returns escaped name
 */
const escapeQuotes = (filename: string): string => filename.replaceAll(/['\\]/gv, String.raw`\$&`);

/**
 * Generate the content of a barrel file.
 *
 * @param param - params
 * @param param.files - files to re-export, relative to the barrel: siblings, and `<dir>/index.*`
 * @param param.types - files (by output name) that should only re-export types
 * @param [param.subdirectories] - the barrel also re-exports subdirectories, kept in its marker
 * @returns barrel file content
 */
export const generateBarrelFile = ({
    files,
    types,
    subdirectories = false,
}: {
    files: string[];
    types: Set<string>;
    subdirectories?: boolean;
}): string =>
    [
        // Idempotent
        subdirectories ? SUBDIRECTORIES_MARKER : MARKER,
        '',
        ...[
            ...new Set(
                files.map(file => {
                    const ext = Path.extname(file);
                    const base = file.slice(0, -ext.length);

                    // `.tsx` compiles to `.js`, like `.ts`
                    return `${base}${ext === '.tsx' ? '.js' : ext.replace('t', 'j')}`;
                })
            ),
        ]
            .toSorted(compare)
            .map(
                filename =>
                    `export ${types.has(filename) ? 'type ' : ''}* from './${escapeQuotes(filename)}';`
            ),
        '',
    ].join('\n');

/**
 * An export of everything in another file, in any formatter's style.
 */
const exportPattern =
    /^export (?<type>type )?\* from (?<quote>["'])\.\/(?<filename>.+)\k<quote>;?$/v;

/**
 * What barrelify exports from: a sibling file, or a subdirectory's index file. The extension may be a source file's.
 */
const filenamePattern = /^[^\/]+(?:\/index)?\.[cm]?[jt]s$/v;

/**
 * Read the lines below the marker of a barrel.
 *
 * Judged by its form, so an export is one that barrelify writes even if its file is gone.
 *
 * @param data - existing barrel file content
 * @returns the files that are re-exported as types only, by output name, and every line that barrelify doesn't write
 */
export const parseBarrel = (
    data: string
): { types: Set<string>; unknownLines: { line: number; text: string }[] } => {
    const types = new Set<string>();
    const unknownLines: { line: number; text: string }[] = [];

    for (const [index, raw] of data.split('\n').entries()) {
        const text = raw.trim();
        // The first line is the marker
        if (index === 0 || text === '') {
            continue;
        }
        const groups = exportPattern.exec(text)?.groups;
        if (!groups || !filenamePattern.test(groups.filename!)) {
            unknownLines.push({ line: index + 1, text });
        } else if (groups.type !== undefined) {
            types.add(
                groups
                    .filename!.replaceAll(/\\(?<escaped>["'\\])/gv, '$<escaped>')
                    .replace(/ts$/v, 'js')
            );
        }
    }

    return { types, unknownLines };
};

interface IndexFile {
    readonly filePath: string;
    readonly data: string;
    // The first line, which makes the file a barrel if it is one of the markers
    readonly marker: string;
}

/**
 * Load an index file as text, where a byte order mark can't hide its marker.
 *
 * @param filePath - fully resolved path to file
 * @returns its content, without a byte order mark
 */
const readIndexFile = async (filePath: string): Promise<IndexFile> => {
    const raw = await readFile(filePath, 'utf8');
    const data = raw.startsWith(byteOrderMark) ? raw.slice(byteOrderMark.length) : raw;
    return { filePath, data, marker: data.split(/\r?\n/v, 1)[0]!.trimEnd() };
};

const isBarrel = ({ marker }: IndexFile): boolean =>
    marker === MARKER || marker === SUBDIRECTORIES_MARKER;

/**
 * A comment that is nothing but a marker, however it is written.
 */
const markerPattern = /^\/[*\/]+\s*auto[\s\-_]?barrel(?:\s+subdir\w*)?\s*(?:\*\/)?$/iv;

/**
 * Refuse a marker that has no effect: one that isn't on the first line, or isn't exact. Its file would be left as it is,
 * and reading a misspelt `subdirectories` as the plain marker would drop the exports it asks for.
 *
 * @param indexFiles - index files that aren't barrels
 * @throws {ExpectedError} naming the line of each such marker
 */
const assertNoStrayMarkers = (indexFiles: readonly IndexFile[]): void => {
    const strays = indexFiles
        .toSorted((a, b) => compare(a.filePath, b.filePath))
        .flatMap(({ filePath, data }) =>
            data
                .split('\n')
                .map((line, index) => ({ line: index + 1, text: line.trim() }))
                .filter(
                    ({ line, text }) =>
                        markerPattern.test(text) || (line === 1 && text.startsWith(MARKER))
                )
                .map(({ line, text }) => `${filePath}:${line}: ${text}`)
        );
    if (strays.length > 0) {
        throw new ExpectedError(
            [
                `The first line of a barrel must be exactly "${MARKER}" or "${SUBDIRECTORIES_MARKER}". Correct these lines, or remove them if the file is not a barrel:`,
                ...strays,
            ].join('\n')
        );
    }
};

/**
 * Refuse lines that writing the barrel would erase for good.
 *
 * @param barrels - every barrel
 * @throws {ExpectedError} naming each line that barrelify doesn't write
 */
const assertOnlyExports = (barrels: readonly IndexFile[]): void => {
    const unknown = barrels
        .toSorted((a, b) => compare(a.filePath, b.filePath))
        .flatMap(({ filePath, data }) =>
            parseBarrel(data).unknownLines.map(({ line, text }) => `${filePath}:${line}: ${text}`)
        );
    if (unknown.length > 0) {
        throw new ExpectedError(
            [
                "Everything below the marker of a barrel is replaced, and these are not lines that barrelify writes, such as `export * from './file.js';`. Move them to another file in the directory, which the barrel then exports, or remove the marker to write the file by hand:",
                ...unknown,
            ].join('\n')
        );
    }
};

/**
 * Barrel a single file.
 * Returns true if file was out-of-sync.
 *
 * @param barrel - barrel to update
 * @param param - params
 * @param param.dryRun - if true, do not actually write file
 * @param param.excluded - absolute paths of files to leave out of the barrel
 * @param param.isGitignored - gitignore rules covering the file
 * @returns true if updated
 */
const didUpdateBarrelFile = async (
    { filePath, data, marker }: IndexFile,
    {
        dryRun,
        excluded,
        isGitignored,
    }: {
        dryRun: boolean;
        excluded: ReadonlySet<string>;
        isGitignored: IsGitignored;
    }
): Promise<boolean> => {
    const isSubdirectories = marker === SUBDIRECTORIES_MARKER;

    const files = await findFilesForIndex(filePath, isGitignored, {
        subdirectories: isSubdirectories,
        excluded,
    });

    const { updated } = await populateFile(
        {
            filePath,
            content: generateBarrelFile({
                files,
                types: parseBarrel(data).types,
                subdirectories: isSubdirectories,
            }),
        },
        {
            dryRun,
            check: false,
        }
    );
    return updated;
};

/**
 * Update all barrel files in current working directory.
 *
 * Optionally ignore some index files, leave some files out of barrels, and skip writes ("dry run").
 *
 * Updated files are in code-unit order.
 *
 * @param param - params
 * @param param.cwd - directory to search/update index files
 * @param param.dryRun - if true, skip writes
 * @param param.ignore - list of files/blobs to ignore when searching for index files
 * @param param.exclude - globs of files to leave out of every barrel's exports
 * @returns how many barrels there are, and the ones that got updated
 * @rejects {ExpectedError} if an index file has a marker that isn't exact or isn't its first line, or if a barrel has a line that barrelify doesn't write
 */
export const barrelFiles = async ({
    cwd,
    dryRun,
    ignore,
    exclude,
}: {
    cwd: string;
    dryRun: boolean;
    ignore: readonly string[];
    exclude: readonly string[];
}): Promise<{ barrelCount: number; updated: string[] }> => {
    // Loaded once: every index file is inside `cwd`, so the same rules cover all of them
    const [isGitignored, excluded] = await Promise.all([
        loadGitignore(cwd),
        findExcludedFiles({ dir: cwd, exclude }),
    ]);
    const indexFiles = await findIndexFiles({ dir: cwd, ignore, isGitignored });

    const candidates = await Promise.all(
        indexFiles.map(async file => readIndexFile(Path.resolve(cwd, file)))
    );
    const barrels = candidates.filter(file => isBarrel(file));
    // Before any is written
    assertNoStrayMarkers(candidates.filter(file => !isBarrel(file)));
    assertOnlyExports(barrels);

    const updated = await Promise.all(
        barrels.map(async barrel =>
            (await didUpdateBarrelFile(barrel, { dryRun, excluded, isGitignored }))
                ? barrel.filePath
                : null
        )
    );

    return {
        barrelCount: barrels.length,
        updated: updated.filter(filePath => filePath !== null).toSorted(compare),
    };
};
