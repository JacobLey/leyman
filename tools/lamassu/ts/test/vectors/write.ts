import { mkdir, rm, writeFile } from 'node:fs/promises';
import { SPEC_VERSION } from '#internal/lib/spec-version.js';
import { vectorFiles } from '#test/vectors/files.js';
import { computeVectors } from '#test/vectors/vectors.js';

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

// Writes the test vectors: `nx run lamassu:generate-vectors`. The source files, not the copy installed in node_modules,
// and the directory is emptied first, so a policy whose cases are gone leaves no file behind
const data = new URL('../../../test-vectors/data/', import.meta.url);
await rm(data, { recursive: true, force: true });
const files = vectorFiles(await computeVectors(SPEC_VERSION));
for (const [path, content] of files) {
    const file = new URL(path, data);
    await mkdir(new URL('./', file), { recursive: true });
    await writeFile(file, `${toAscii(JSON.stringify(content, null, 2))}\n`);
}
