const nonAsciiWhitespace =
    '\u{85}\u{A0}\u{1680}\u{2000}\u{2001}\u{2002}\u{2003}\u{2004}\u{2005}\u{2006}\u{2007}\u{2008}\u{2009}\u{200A}\u{2028}\u{2029}\u{202F}\u{205F}\u{3000}';
// Unicode's White_Space property, spelled out because each language's trim function removes a different set
const whitespace = `\t\n\v\f\r ${nonAsciiWhitespace}`;

/**
 * A regular expression that matches a string holding a character that isn't white space (SPEC.md section 2, "Strings"),
 * for the JSON Schema. The characters are written as themselves, which every regular expression dialect reads alike.
 */
export const nonBlankPattern = `[^${whitespace}]`;

/**
 * Whether a string is well-formed Unicode: no lone surrogate (SPEC.md section 2, "Strings"). Every language reads such a
 * string as the same characters; a lone surrogate has no UTF-8 encoding, so a language whose strings are UTF-8 would
 * read another string (Go's JSON decoder writes U+FFFD for it), and two values the gate holds apart could compare equal.
 *
 * @param value - a string
 * @returns whether every surrogate in it is half of a pair
 */
export const isWellFormed = (value: string): boolean => value.isWellFormed();

/**
 * A regular expression that matches only a well-formed string, for the JSON Schema, whose patterns match by code point
 * (ECMA-262 with the `u` flag): a surrogate pair is one code point outside the range, a lone surrogate one inside it.
 */
export const wellFormedPattern = String.raw`^[^\uD800-\uDFFF]*$`;

/**
 * Whether a string is blank: empty, or only white space (SPEC.md section 2, "Strings").
 *
 * @param value - a reason or a name
 * @returns whether it holds nothing but white space
 */
export const isBlank = (value: string): boolean => {
    for (const character of value) {
        if (!whitespace.includes(character)) {
            return false;
        }
    }
    return true;
};

/**
 * The number of characters to insert, remove or replace to turn one word into another (the Levenshtein distance).
 *
 * @param a - a word
 * @param b - another word
 * @returns the distance, 0 for equal words
 */
const distance = (a: string, b: string): number => {
    // The distance of each start of `b` from the letters of `a` so far
    let previous = Array.from({ length: b.length + 1 }, (_, index) => index);
    for (const letter of a) {
        const current = [previous[0]! + 1];
        for (const against of b) {
            const column = current.length;
            current.push(
                Math.min(
                    previous[column]! + 1,
                    current[column - 1]! + 1,
                    previous[column - 1]! + Number(letter !== against)
                )
            );
        }
        previous = current;
    }
    return previous.at(-1)!;
};

/**
 * What an error about an unknown name adds after it: the known name it was probably meant to be, ignoring case, when
 * one is close (at most half of the longer name differs), and otherwise every known name.
 *
 * @param name - the name that isn't known
 * @param known - the names that are
 * @returns the hint, in parentheses
 */
export const nameHint = (name: string, known: readonly string[]): string => {
    const [nearest] = known
        .map(candidate => ({
            candidate,
            changes: distance(name.toLowerCase(), candidate.toLowerCase()),
        }))
        .filter(({ candidate, changes }) => changes * 2 <= Math.max(name.length, candidate.length))
        .toSorted((a, b) => a.changes - b.changes);
    if (nearest !== undefined) {
        return `(did you mean "${nearest.candidate}"?)`;
    }
    return known.length === 0 ? '(it takes none)' : `(it takes ${known.join(', ')})`;
};
