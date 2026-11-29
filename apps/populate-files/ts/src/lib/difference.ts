import { uint8ArrayToString } from 'uint8array-extras';

/**
 * Longest part of a line shown, so one long line (like minified JSON) keeps the message short.
 */
const maxExcerptLength = 60;

/**
 * A line as quoted JSON, so whitespace (a tab or a trailing space) is visible, cut to `maxExcerptLength` UTF-16 code
 * units.
 *
 * @param line - line, or `undefined` past the last line
 * @returns quoted excerpt, or `end of file`
 */
const excerpt = (line: string | undefined): string => {
    if (line === undefined) {
        return 'end of file';
    }
    return line.length > maxExcerptLength
        ? `${JSON.stringify(line.slice(0, maxExcerptLength))}…`
        : JSON.stringify(line);
};

/**
 * Where a file's content first differs from what would be written: the line number (from 1), and that line in both.
 * Content that is the same text but different bytes (invalid UTF-8) has no line to show.
 *
 * @param existing - content of the file
 * @param generated - content that would be written
 * @returns short description of the first difference
 */
export const describeDifference = (existing: Uint8Array, generated: Uint8Array): string => {
    const found = uint8ArrayToString(existing).split('\n');
    const expected = uint8ArrayToString(generated).split('\n');
    const index = expected.findIndex((line, i) => line !== found[i]);
    const line = index === -1 && found.length > expected.length ? expected.length : index;
    return line === -1
        ? 'bytes differ'
        : `line ${line + 1}: expected ${excerpt(expected[line])}, found ${excerpt(found[line])}`;
};
