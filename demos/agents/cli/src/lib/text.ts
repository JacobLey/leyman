/**
 * What isn't safe to print: anything but letters, marks, numbers, punctuation, symbols and spaces that show, or a whole
 * emoji. That leaves out control characters (an escape sequence that rewrites the terminal, a carriage return that
 * hides what came before) and characters that show as nothing or reorder what's around them (zero-width, bidirectional
 * overrides, private use, half of a surrogate pair), without having to list them.
 *
 * An emoji is matched first and kept whole, as some are held together by a zero-width joiner.
 */
const unprintable =
    /(?<emoji>\p{RGI_Emoji})|[^[\p{L}\p{M}\p{N}\p{P}\p{S}\p{Zs}]--\p{Default_Ignorable_Code_Point}]/gv;

const hexadecimal = 16;
const escapeLength = 4;

/**
 * A character as JSON would escape it: `\u` and four digits for each UTF-16 unit.
 *
 * @param character - To escape
 * @returns It, escaped, e.g. `\u001b`
 */
const escaped = (character: string): string =>
    Array.from({ length: character.length }, (_, index) => {
        // eslint-disable-next-line unicorn/prefer-code-point -- JSON escapes UTF-16 units, so an emoji's halves apart
        const unit = character.charCodeAt(index);
        return String.raw`\u${unit.toString(hexadecimal).padStart(escapeLength, '0')}`;
    }).join('');

/**
 * Text from elsewhere (a note, an error, an authorization server), made safe to print to a terminal: whoever reads the
 * output, a person or an agent, sees everything that's there. What isn't safe is printed escaped, e.g. `\u001b`.
 *
 * @param text - From elsewhere
 * @param keep - Control characters to leave as they are, e.g. a body's newlines and tabs
 * @returns It, printable
 */
export const printable = (text: string, keep: readonly string[] = []): string =>
    text.replaceAll(unprintable, (character, emoji?: string) =>
        emoji !== undefined || keep.includes(character) ? character : escaped(character)
    );

/**
 * JSON that is safe to print too. Outside its strings JSON is all printable, and inside them the escapes are JSON's own,
 * so parsing it gives back the text as it was.
 *
 * @param value - To print
 * @returns It, as one line of JSON
 */
export const printableJson = (value: unknown): string => printable(JSON.stringify(value));
