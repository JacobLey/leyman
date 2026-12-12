import { writeFile } from 'node:fs/promises';
import { SPEC_VERSION } from '#internal/lib/spec-version.js';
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

// Writes the test vectors: `nx run lamassu:generate-vectors`
await writeFile(
    // The source file, not the copy installed in node_modules
    new URL('../../../test-vectors/data/test-vectors.json', import.meta.url),
    `${toAscii(JSON.stringify(await computeVectors(SPEC_VERSION), null, 2))}\n`
);
