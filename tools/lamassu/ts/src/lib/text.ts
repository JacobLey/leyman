// Unicode's White_Space property, spelled out because each language's trim function removes a different set
const whitespace =
    '\t\n\v\f\r \u{85}\u{A0}\u{1680}\u{2000}\u{2001}\u{2002}\u{2003}\u{2004}\u{2005}\u{2006}\u{2007}\u{2008}\u{2009}\u{200A}\u{2028}\u{2029}\u{202F}\u{205F}\u{3000}';

/**
 * A regular expression that matches a string holding a character that isn't white space (SPEC.md section 2, "Strings"),
 * for the JSON Schema. The characters are written as themselves, which every regular expression dialect reads alike.
 */
export const nonBlankPattern = `[^${whitespace}]`;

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
