import type { ReadInputText } from './lib/options.js';
import type { InputText, OutputEncoding, Uint8ArrayBuffer } from './lib/types.js';
import { IsoCryptoInputError, ownError, platformError } from './lib/errors.js';
import { checkOutputEncoding, invalidText, readInputText } from './lib/options.js';
import { defaultEncoding } from './lib/types.js';

const BITS_PER_HEX = 4;
const HEX_PER_BYTE = 2;

const encoder = new TextEncoder();
// By default a leading byte order mark is dropped, so text would not come back as it was encoded
const decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });
const lossyDecoder = new TextDecoder('utf-8', { ignoreBOM: true });
const { atob, btoa } = globalThis;

/**
 * Encodes text as UTF-8.
 *
 * @param str - text
 * @returns UTF-8 bytes
 * @throws {IsoCryptoInputError} for text with a lone surrogate, which `TextEncoder` writes as U+FFFD, so different text
 * would give the same bytes
 */
const fromUtf8 = (str: string): Uint8ArrayBuffer => {
    if (!str.isWellFormed()) {
        throw invalidText(
            'Text has a lone surrogate, which has no UTF-8. To read it as iso-crypto 4 did, with U+FFFD in its place, ' +
                "pass { text, encoding: 'unsafe-lossy-utf8' }"
        );
    }
    return encoder.encode(str);
};
/**
 * Decodes UTF-8 bytes to text.
 *
 * @see {@link https://encoding.spec.whatwg.org/#dom-textdecoder-decode} (a fatal decoder throws a `TypeError`)
 *
 * @param bytes - UTF-8 bytes
 * @returns text
 * @throws {IsoCryptoInputError} for bytes that aren't UTF-8, which have no text to give them back
 */
const toUtf8 = (bytes: Uint8ArrayBuffer): string => {
    try {
        return decoder.decode(bytes);
    } catch (error) {
        // By name, as `TextDecoder` can be of another realm than this module, whose `TypeError` is another class
        if ((error as Error).name === 'TypeError') {
            throw invalidText(
                "Bytes are not valid UTF-8. Encode raw bytes as 'hex' or 'base64', or as 'unsafe-lossy-utf8' for text " +
                    'with U+FFFD in place of what is not valid, as iso-crypto 4 gave'
            );
        }
        // Not about the bytes, such as text longer than the engine's strings
        throw error;
    }
};

/**
 * Convert a base64-encoded string to base64url.
 * Idempotent.
 *
 * @param text - base64 text
 * @returns base64url text
 */
const base64url = (text: string): string =>
    text.replaceAll('=', '').replaceAll('+', '-').replaceAll('/', '_');

const EXTRA_EQUALS = '====';
/**
 * Convert a base64url-encoded string to base64.
 * Idempotent.
 *
 * @param text - base64url text
 * @returns base64 text
 */
const base64standard = (text: string): string => {
    const charReplaced = text.replaceAll('-', '+').replaceAll('_', '/');
    let appendEquals =
        charReplaced + '='.repeat((BITS_PER_HEX - (text.length % BITS_PER_HEX)) % BITS_PER_HEX);
    while (appendEquals.endsWith(EXTRA_EQUALS)) {
        appendEquals = appendEquals.slice(0, -EXTRA_EQUALS.length);
    }
    return appendEquals;
};

/**
 * Bytes converted to characters per call, as spreading a large buffer into arguments overflows the stack.
 */
const BINARY_CHUNK_BYTES = 0x8000;
const toBinaryString = (buf: Uint8ArrayBuffer): string => {
    let binary = '';
    for (let i = 0; i < buf.length; i += BINARY_CHUNK_BYTES) {
        binary += String.fromCodePoint(...buf.subarray(i, i + BINARY_CHUNK_BYTES));
    }
    return binary;
};

const toBase64 = (buf: Uint8ArrayBuffer): string => base64url(btoa(toBinaryString(buf)));
/**
 * Decodes base64 or base64url text, of any padding and whatever its leftover bits are, to bytes.
 *
 * A plain loop, as `Uint8Array.from` with a mapping callback is about 20 times slower on large inputs.
 *
 * @param text - base64 or base64url text, without whitespace
 * @returns decoded bytes
 * @throws {IsoCryptoInputError} for text that isn't base64 or base64url at all
 */
const bytesFromBase64 = (text: string): Uint8ArrayBuffer => {
    let binary: string;
    try {
        binary = atob(base64standard(text));
    } catch (error) {
        throw platformError(IsoCryptoInputError, 'Text is not valid base64 or base64url', error);
    }
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) {
        bytes[i] = binary.codePointAt(i)!;
    }
    return bytes;
};

/**
 * Drops the ASCII whitespace `atob` ignores. First, as the padding goes by the length of the text without it.
 *
 * @param str - base64 or base64url text
 * @returns text without whitespace
 */
const withoutWhitespace = (str: string): string => str.replaceAll(/[\t\n\f\r ]/gv, '');

const fromLooseBase64 = (str: string): Uint8ArrayBuffer => bytesFromBase64(withoutWhitespace(str));

const BASE64_GROUP = 4;
/**
 * The last group of base64 or base64url characters, padded or not. Two characters hold a byte and 4 bits, and three hold
 * two bytes and 2 bits, so the last of them is one whose leftover bits are zero.
 *
 * @see {@link https://www.rfc-editor.org/rfc/rfc4648#section-3.5}
 */
const strictLastGroup = /^(?:[^=]{4}|[^=]{2}[048AEIMQUYcgkosw]=?|[^=][AQgw](?:==)?)$/v;

/**
 * Decodes base64 or base64url text to bytes. Without whitespace and padding, and in one alphabet, no two texts give the
 * same bytes.
 *
 * Only the last group can be padded or have leftover bits, so the check takes as long for any length of text.
 *
 * @param str - base64 or base64url text
 * @returns decoded bytes
 * @throws {IsoCryptoInputError} for text that isn't valid base64 or base64url: with another character, the wrong
 * padding, or leftover bits that aren't zero
 */
const fromBase64 = (str: string): Uint8ArrayBuffer => {
    const text = withoutWhitespace(str);
    const bytes = bytesFromBase64(text);
    const lastGroup = text.slice(-(text.length % BASE64_GROUP || BASE64_GROUP));
    if (text !== '' && !strictLastGroup.test(lastGroup)) {
        throw invalidText(
            'Text is not valid base64 or base64url: it has the wrong padding, or bits left over after its last byte ' +
                "that are not zero. To read it as iso-crypto 4 did, pass { text, encoding: 'unsafe-loose-base64' }"
        );
    }
    return bytes;
};

const LOW_DIGIT_MASK = 0xf;
/**
 * Character code of each hex digit, by its value.
 */
const hexCodes = encoder.encode('0123456789abcdef');
/**
 * Value of each hex digit, in either case, by its character code.
 */
const hexValues = new Uint8Array(encoder.encode('f')[0]! + 1);
for (const [value, code] of hexCodes.entries()) {
    hexValues[code] = value;
    hexValues[encoder.encode(String.fromCodePoint(code).toUpperCase())[0]!] = value;
}

/**
 * Encodes bytes to hex text.
 * The characters are written as bytes, then decoded at once, as a string per byte takes a hundred times the memory.
 *
 * @param buf - bytes
 * @returns hex text
 */
const toHex = (buf: Uint8ArrayBuffer): string => {
    const codes = new Uint8Array(buf.length * HEX_PER_BYTE);
    for (const [i, byte] of buf.entries()) {
        codes[i * HEX_PER_BYTE] = hexCodes[byte >> BITS_PER_HEX]!;
        codes[i * HEX_PER_BYTE + 1] = hexCodes[byte & LOW_DIGIT_MASK]!;
    }
    return decoder.decode(codes);
};
/**
 * Decodes hex text of any length to bytes. An odd length implies a leading 0, as in `(10).toString(16)`.
 *
 * @param str - hex text
 * @returns decoded bytes
 * @throws {IsoCryptoInputError} for text with any other character
 */
const fromLooseHex = (str: string): Uint8ArrayBuffer => {
    // Looks for a character that isn't hex, rather than match them all, which overflows V8's stack for long text
    if (/[^\da-f]/iv.test(str)) {
        throw ownError(
            IsoCryptoInputError,
            'Hex text contains characters other than 0-9 and a-f',
            message => new TypeError(message)
        );
    }
    const offset = str.length % HEX_PER_BYTE;
    const bytes = new Uint8Array((str.length + offset) / HEX_PER_BYTE);
    for (let i = 0; i < str.length; i++) {
        const index = (i + offset) >> 1;
        bytes[index] = (bytes[index]! << BITS_PER_HEX) | hexValues[str.codePointAt(i)!]!;
    }
    return bytes;
};

/**
 * Decodes hex text to bytes, two characters to a byte, so no two texts in one case give the same bytes.
 *
 * @param str - hex text
 * @returns decoded bytes
 * @throws {IsoCryptoInputError} for text with any other character, or an odd number of them
 */
const fromHex = (str: string): Uint8ArrayBuffer => {
    const bytes = fromLooseHex(str);
    if (str.length % HEX_PER_BYTE !== 0) {
        throw invalidText(
            'Hex text has an odd number of characters, so part of it is missing. To read it as iso-crypto 4 did, with ' +
                "a 0 before it, pass { text, encoding: 'unsafe-loose-hex' }"
        );
    }
    return bytes;
};

const decodeRead = ({ encoding, text }: ReadInputText): Uint8ArrayBuffer => {
    if (encoding === 'raw') {
        return text;
    }
    if (encoding === 'utf8') {
        return fromUtf8(text);
    }
    if (encoding === 'unsafe-lossy-utf8') {
        return encoder.encode(text);
    }
    if (encoding === 'hex') {
        return fromHex(text);
    }
    if (encoding === 'unsafe-loose-hex') {
        return fromLooseHex(text);
    }
    return encoding === 'unsafe-loose-base64' ? fromLooseBase64(text) : fromBase64(text);
};

/**
 * Decodes the incoming text to a Uint8Array.
 *
 * Encoding of text is inferred as UTF-8 if not otherwise specified.
 *
 * @param input - text to decode
 * @returns decoded
 * @throws {IsoCryptoInputError} for input that isn't `InputText`, UTF-8 text with a lone surrogate, hex text with
 * characters other than 0-9 and a-f (in either case) or an odd number of them, or text that isn't valid base64 or base64url
 */
export const decode = (input: InputText): Uint8ArrayBuffer => decodeRead(readInputText(input));

/**
 * Decodes the incoming text to bytes of its own, where `decode` gives bytes on the caller's memory for bytes.
 *
 * An asynchronous function reads every input it uses after its first `await` with this, before that `await`. The caller
 * may change the bytes once the function is called, as by wiping a key or reusing a buffer, and Web Crypto copies its
 * inputs when called for the same reason.
 *
 * @see {@link https://w3c.github.io/webcrypto/#SubtleCrypto-method-encrypt} (step 2, "getting a copy of the bytes")
 *
 * @param input - text to decode
 * @returns decoded, on memory nothing else holds
 * @throws {IsoCryptoInputError} for input `decode` refuses
 */
export const decodeCopy = (input: InputText): Uint8ArrayBuffer => {
    const read = readInputText(input);
    return read.encoding === 'raw' ? new Uint8Array(read.text) : decodeRead(read);
};

/**
 * Encodes the incoming content as text.
 *
 * @param input - content to encoded
 * @param [encoding] - encoding to use, defaults to UTF-8
 * @returns encoded
 * @throws {IsoCryptoInputError} for an encoding other than `base64`, `base64url`, `hex`, `utf8` or `unsafe-lossy-utf8`,
 * bytes that aren't valid UTF-8 for `utf8`, or input `decode` refuses
 */
export const encode = (
    input: InputText,
    encoding: OutputEncoding | undefined = defaultEncoding
): string => {
    checkOutputEncoding(encoding);
    const buffer = decode(input);

    if (encoding === 'utf8') {
        return toUtf8(buffer);
    }
    if (encoding === 'unsafe-lossy-utf8') {
        return lossyDecoder.decode(buffer);
    }
    if (encoding === 'hex') {
        return toHex(buffer);
    }

    const url = toBase64(buffer);
    return encoding === 'base64' ? base64standard(url) : url;
};
