import { XeneverXmlError } from '#internal/lib/errors.js';

/**
 * @import { parse } from '#internal/lib/parse.js'
 */

// Byte order marks as Latin-1 reads them ([XML 1.0 Appendix F](https://www.w3.org/TR/xml/#sec-guessing))
const utf16beMark = '\u{FE}\u{FF}';
const utf16leMark = '\u{FF}\u{FE}';
const utf8Mark = '\u{EF}\u{BB}\u{BF}';

/**
 * Byte order marks, and the encoding each is of.
 */
const byteOrderMarks = [
    { mark: utf16beMark, encoding: 'utf-16be' },
    { mark: utf16leMark, encoding: 'utf-16le' },
    { mark: utf8Mark, encoding: 'utf8' },
] as const;

/**
 * The encoding an XML declaration names, at the start of a document.
 */
const encodingDeclaration =
    /^\u{FEFF}?<\?xml[\t\n\r ][^>]*?[\t\n\r ]encoding[\t\n\r ]*=[\t\n\r ]*["'](?<label>[^"']+)["']/v;

/**
 * How many bytes an XML declaration may take: more than one that says anything needs.
 */
const declarationLength = 1024;

/**
 * Fails on a document that can't be decoded.
 *
 * @param message - why
 * @param cause - the decoder's error, if any
 * @throws {XeneverXmlError} always, at the start of the document
 */
const fail = (message: string, cause?: unknown): never => {
    throw new XeneverXmlError(message, { line: 1, column: 1, offset: 0, path: '/', cause });
};

/**
 * Decoder of an encoding, which fails on bytes that aren't of it.
 *
 * @param label - name of the encoding, as declared
 * @returns the decoder, which keeps the byte order mark
 * @throws {XeneverXmlError} when there is none
 */
const createDecoder = (label: string): TextDecoder => {
    try {
        return new TextDecoder(label, { fatal: true, ignoreBOM: true });
    } catch (error) {
        return fail(`The encoding ${JSON.stringify(label)} is not supported`, error);
    }
};

/**
 * Decodes the bytes of an XML document to the text {@link parse} takes, as an XML processor would
 * ([XML 1.0 §4.3.3](https://www.w3.org/TR/xml/#charencoding)): by its byte order mark, else by the encoding its
 * XML declaration names, else as UTF-8. Any encoding `TextDecoder` knows is supported, by the names it knows it by.
 *
 * @example
 * ```ts
 * const value = parse(decodeXml(await readFile('order.xml')), order);
 * ```
 *
 * @param bytes - the document, such as a `Buffer`
 * @returns its text, with its byte order mark if it has one, which `parse` skips
 * @throws {XeneverXmlError} when the bytes aren't of the encoding, it isn't supported, or a byte order mark
 * contradicts the declaration
 */
export const decodeXml = (bytes: Uint8Array): string => {
    const start = bytes.subarray(0, declarationLength);
    // A declaration is ASCII in every encoding without a mark, and any byte is a character of Latin-1.
    const latin1 = new TextDecoder('latin1');
    const startText = latin1.decode(start);
    const marked = byteOrderMarks.find(({ mark }) => startText.startsWith(mark))?.encoding;
    const startDecoder = new TextDecoder(marked ?? 'latin1');
    const declared = encodingDeclaration.exec(startDecoder.decode(start))?.groups?.label;

    const decoder = createDecoder(marked ?? declared ?? 'utf8');
    const { encoding } = decoder;
    const isUtf16 = encoding.startsWith('utf-16');
    if (marked === undefined && isUtf16) {
        fail(`The declared encoding is ${JSON.stringify(declared)}, which needs a byte order mark`);
    }
    if (marked !== undefined && declared !== undefined) {
        // Compared by the encodings they name: `UTF-16` is either byte order.
        const { encoding: named } = createDecoder(declared);
        if (named !== encoding && !(isUtf16 && named.startsWith('utf-16'))) {
            fail(
                `The byte order mark is of ${encoding}, and the declared encoding is ${JSON.stringify(declared)}`
            );
        }
    }
    try {
        return decoder.decode(bytes);
    } catch (error) {
        return fail(`The document is not valid ${encoding}`, error);
    }
};
