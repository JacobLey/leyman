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
 * Parse files that are explicitly re-exported as types only.
 *
 * Returns every TS/JS extension variant of each file name.
 *
 * @param file - existing barrel file content
 * @returns set of type-only file names
 */
export const parseTypes = (file: string): Set<string> => {
    const matches = file.matchAll(
        // eslint-disable-next-line sonarjs/unused-named-groups -- Read from each match's `groups` below, which the rule doesn't follow through `matchAll`
        /^export type \* from '\.\/(?<filename>.+)\.(?<extension>[cm]?[jt]s)';$/gmv
    );

    const result = new Set<string>();

    for (const match of matches) {
        const { extension } = match.groups!;
        const filename = match.groups!.filename!.replaceAll(/\\(?<escaped>['\\])/gv, '$<escaped>');

        result.add(`${filename}.${extension!}`);
        result.add(`${filename}.${extension!.replace('j', 't')}`);
        result.add(`${filename}.${extension!.replace('t', 'j')}`);
    }

    return result;
};

/**
 * An index file that starts with a marker.
 */
interface Barrel {
    readonly filePath: string;
    readonly data: string;
    readonly marker: string;
}

/**
 * Read an index file, if it is a barrel.
 *
 * @param filePath - fully resolved path to file
 * @returns barrel, or null if its first line isn't a marker, or anything that looks like one
 */
const readBarrel = async (filePath: string): Promise<Barrel | null> => {
    const raw = await readFile(filePath, 'utf8');
    const data = raw.startsWith(byteOrderMark) ? raw.slice(byteOrderMark.length) : raw;
    return data.startsWith(MARKER)
        ? { filePath, data, marker: data.split(/\r?\n/v, 1)[0]!.trimEnd() }
        : null;
};

/**
 * Refuse first lines that only start with the marker. Reading a misspelt `subdirectories` as the plain marker would drop
 * the exports it asks for.
 *
 * @param barrels - every barrel
 * @throws {ExpectedError} naming each file with an unknown marker
 */
const assertKnownMarkers = (barrels: readonly Barrel[]): void => {
    const unknown = barrels
        .filter(({ marker }) => marker !== MARKER && marker !== SUBDIRECTORIES_MARKER)
        .map(({ filePath, marker }) => `${filePath}: ${marker}`)
        .toSorted(compare);
    if (unknown.length > 0) {
        throw new ExpectedError(
            [
                `The first line of a barrel must be exactly "${MARKER}" or "${SUBDIRECTORIES_MARKER}":`,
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
    { filePath, data, marker }: Barrel,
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
                types: parseTypes(data),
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
 * Returns list of all files that got updated, in code-unit order.
 *
 * @param param - params
 * @param param.cwd - directory to search/update index files
 * @param param.dryRun - if true, skip writes
 * @param param.ignore - list of files/blobs to ignore when searching for index files
 * @param param.exclude - globs of files to leave out of every barrel's exports
 * @returns list of all files that got updated
 * @rejects {ExpectedError} if the first line of an index file starts with the marker, but isn't one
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
}): Promise<string[]> => {
    // Loaded once: every index file is inside `cwd`, so the same rules cover all of them
    const [isGitignored, excluded] = await Promise.all([
        loadGitignore(cwd),
        findExcludedFiles({ dir: cwd, exclude }),
    ]);
    const indexFiles = await findIndexFiles({ dir: cwd, ignore, isGitignored });

    const candidates = await Promise.all(
        indexFiles.map(async file => readBarrel(Path.resolve(cwd, file)))
    );
    const barrels = candidates.filter(barrel => barrel !== null);
    // Before any is written
    assertKnownMarkers(barrels);

    const updated = await Promise.all(
        barrels.map(async barrel =>
            (await didUpdateBarrelFile(barrel, { dryRun, excluded, isGitignored }))
                ? barrel.filePath
                : null
        )
    );

    return updated.filter(filePath => filePath !== null).toSorted(compare);
};
