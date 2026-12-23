import { uint8ArrayToString } from 'uint8array-extras';

/**
 * Longest part of a line shown, so one long line (like minified JSON) keeps the message short.
 */
const maxExcerptLength = 60;

/**
 * Most characters shown before the first that differs, when that is too far into the line to show its start.
 */
const maxLeadLength = 20;

/**
 * Where to start the excerpts of two lines, so that they show the first character that differs.
 *
 * @param a - line
 * @param b - another line, which isn't the same
 * @returns index in both, 0 when their starts already show it
 */
const excerptStart = (a = '', b = ''): number => {
    let same = 0;
    while (same < a.length && a[same] === b[same]) {
        same++;
    }
    return same < maxExcerptLength ? 0 : same - maxLeadLength;
};

/**
 * Part of a line as quoted JSON, so whitespace (a tab or a trailing space) is visible, cut to `maxExcerptLength` UTF-16
 * code units.
 *
 * @param line - line, or `undefined` past the last line
 * @param start - index to start from
 * @returns quoted excerpt with `…` where it is cut, or `end of file`
 */
const excerpt = (line: string | undefined, start: number): string => {
    if (line === undefined) {
        return 'end of file';
    }
    const end = start + maxExcerptLength;
    return `${start > 0 ? '…' : ''}${JSON.stringify(line.slice(start, end))}${line.length > end ? '…' : ''}`;
};

/**
 * Where a file's content first differs from what would be written: the line number (from 1), and that line in both.
 * Content that is the same text but different bytes (invalid UTF-8) has no line to show.
 *
 * @param params - both contents
 * @param params.existing - content of the file
 * @param params.content - content that would be written
 * @param params.isLfText - whether `\r\n` in the file counts as `\n`
 * @returns short description of the first difference
 */
export const describeDifference = ({
    existing,
    content,
    isLfText,
}: {
    readonly existing: Uint8Array;
    readonly content: Uint8Array;
    readonly isLfText: boolean;
}): string => {
    const found = uint8ArrayToString(existing).split(isLfText ? /\r?\n/v : '\n');
    const expected = uint8ArrayToString(content).split('\n');
    const index = expected.findIndex((line, i) => line !== found[i]);
    const line = index === -1 && found.length > expected.length ? expected.length : index;
    if (line === -1) {
        return 'bytes differ';
    }
    const start = excerptStart(expected[line], found[line]);
    return `line ${line + 1}: expected ${excerpt(expected[line], start)}, found ${excerpt(found[line], start)}`;
};
