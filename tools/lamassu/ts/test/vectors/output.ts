import type { AllVectors } from '#test/vectors/files.js';
import { mkdir, rm, writeFile } from 'node:fs/promises';
import { vectorFiles } from '#test/vectors/files.js';

/**
 * Writes a code point as JSON escapes: a surrogate pair above the Basic Multilingual Plane.
 *
 * @param codePoint - a code point
 * @returns its `\uXXXX` escapes
 */
const escaped = (codePoint: number): string => {
    if (codePoint > 0xffff) {
        const offset = codePoint - 0x10000;
        return `${escaped(0xd800 + Math.floor(offset / 0x400))}${escaped(0xdc00 + (offset % 0x400))}`;
    }
    return String.raw`\u${codePoint.toString(16).padStart(4, '0')}`;
};

/**
 * Escapes every character outside printable ASCII, so white space and other invisible characters in the vectors stay
 * visible in the file.
 *
 * @param json - JSON text
 * @returns the same JSON, in ASCII
 */
const toAscii = (json: string): string =>
    json.replaceAll(/[[\P{ASCII}\p{Cc}]--\n]/gv, character => escaped(character.codePointAt(0)!));

/**
 * Computes the vectors, then replaces the directory with their files. The directory is emptied so a policy whose cases
 * are gone leaves no file behind, and only once everything is computed: computing throws on any expectation the cases
 * no longer meet, the usual state while editing one, and that must leave the committed vectors in place.
 *
 * @param directory - the vectors' `data/` directory, with a trailing slash
 * @param compute - computes the vectors
 */
export const writeVectors = async (
    directory: URL,
    compute: () => Promise<AllVectors>
): Promise<void> => {
    const files = vectorFiles(await compute());
    await rm(directory, { recursive: true, force: true });
    for (const [path, content] of files) {
        const file = new URL(path, directory);
        await mkdir(new URL('./', file), { recursive: true });
        await writeFile(file, `${toAscii(JSON.stringify(content, null, 2))}\n`);
    }
};
