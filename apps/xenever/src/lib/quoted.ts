/**
 * Most characters of a value an error message quotes.
 */
const quotedLength = 100;

/**
 * A value from a document as an error message quotes it. Only the start of a long one, so a document can't make
 * a message, and the logs it ends up in, as large as itself.
 *
 * @param text - the value
 * @returns it in double quotes, escaped as in JSON, with its length when only its start is quoted
 */
export const quoted = (text: string): string =>
    text.length <= quotedLength
        ? JSON.stringify(text)
        : `${JSON.stringify(text.slice(0, quotedLength))}... (${text.length} characters)`;
