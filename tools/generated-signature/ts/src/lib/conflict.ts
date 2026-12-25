/**
 * A complete conflict, as Git leaves one in a file: ours, the common ancestor with the `diff3` and `zdiff3` styles, and
 * theirs. Everything but `line` is an offset into the text.
 *
 * https://git-scm.com/docs/git-merge#_how_conflicts_are_presented
 */
interface Conflict {
    /**
     * 1-indexed line of the first marker.
     */
    readonly line: number;
    readonly start: number;
    readonly oursStart: number;
    readonly oursEnd: number;
    readonly theirsStart: number;
    readonly theirsEnd: number;
    readonly end: number;
}

/**
 * A conflict whose last marker is still to come, with `null` for what wasn't reached.
 */
interface OpenConflict {
    /**
     * Number of characters in each of its markers.
     */
    readonly size: number;
    readonly line: number;
    readonly start: number;
    readonly oursStart: number;
    oursEnd: number | null;
    theirsStart: number | null;
}

// 7 characters, or more when a file was also renamed on both sides, or has a `conflict-marker-size` attribute:
// https://git-scm.com/docs/gitattributes#_conflict_marker_size
const markerPattern = /^(?<marker><{7,}|={7,}|>{7,}|\|{7,})(?:[\t\n\r ]|$)/v;

/**
 * Find the complete conflicts in a text. A marker that isn't part of one is text like any other. So is one of another
 * size than its conflict's: Git nests longer ones in an ancestor that has conflicts itself.
 *
 * @param text - whole lines
 * @returns conflicts, in order
 */
const findConflicts = (text: string): Conflict[] => {
    const conflicts: Conflict[] = [];
    // Never narrowed to `null`, which it is only until the first marker
    let open = null as OpenConflict | null;

    let lineStart = 0;
    let line = 0;
    while (lineStart < text.length) {
        line++;
        const newline = text.indexOf('\n', lineStart);
        const lineEnd = newline === -1 ? text.length : newline + 1;
        const { marker = '' } = markerPattern.exec(text.slice(lineStart, lineEnd))?.groups ?? {};
        const size = marker.length;

        if (marker.startsWith('<') && !(open && size > open.size)) {
            // One that is still open was never a conflict
            open = {
                size,
                line,
                start: lineStart,
                oursStart: lineEnd,
                oursEnd: null,
                theirsStart: null,
            };
        } else if (open?.size === size) {
            if (!marker.startsWith('>')) {
                open.oursEnd ??= lineStart;
                if (marker.startsWith('=')) {
                    open.theirsStart ??= lineEnd;
                }
            } else if (open.oursEnd !== null && open.theirsStart !== null) {
                conflicts.push({
                    line: open.line,
                    start: open.start,
                    oursStart: open.oursStart,
                    oursEnd: open.oursEnd,
                    theirsStart: open.theirsStart,
                    theirsEnd: lineStart,
                    end: lineEnd,
                });
                open = null;
            }
        }

        lineStart = lineEnd;
    }
    return conflicts;
};

/**
 * Find the first merge conflict in a text.
 *
 * @param text - whole lines
 * @returns 1-indexed line it starts at, or `null` if there is none
 */
export const findConflict = (text: string): number | null => findConflicts(text)[0]?.line ?? null;

/**
 * The two versions of a file that a merge stopped at, as far as the text shows.
 */
export interface ConflictSides {
    /**
     * 1-indexed line the first conflict starts at.
     */
    readonly line: number;
    readonly ours: string;
    readonly theirs: string;
}

/**
 * Split a text with merge conflicts into its two sides. Each has its own version of every conflict, and both have what
 * merged cleanly.
 *
 * @param text - file content
 * @returns both sides, or `null` without a conflict
 */
export const splitConflicts = (text: string): ConflictSides | null => {
    const conflicts = findConflicts(text);
    const [first] = conflicts;
    if (!first) {
        return null;
    }
    let ours = '';
    let theirs = '';
    let last = 0;
    for (const conflict of conflicts) {
        const merged = text.slice(last, conflict.start);
        ours += merged + text.slice(conflict.oursStart, conflict.oursEnd);
        theirs += merged + text.slice(conflict.theirsStart, conflict.theirsEnd);
        last = conflict.end;
    }
    const rest = text.slice(last);
    return { line: first.line, ours: ours + rest, theirs: theirs + rest };
};
