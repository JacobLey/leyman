import type { ReadInputText } from './lib/options.js';
import type { Encoding, InputText, Uint8ArrayBuffer } from './lib/types.js';
import { IsoCryptoInputError, ownError, platformError } from './lib/errors.js';
import { checkEncoding, readInputText } from './lib/options.js';
import { defaultEncoding } from './lib/types.js';

const BITS_PER_HEX = 4;
const HEX_SIZE = 16;

const encoder = new TextEncoder();
const decoder = new TextDecoder();
const { atob, btoa } = globalThis;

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
 * Decodes base64 or base64url text to bytes.
 * A plain loop, as `Uint8Array.from` with a mapping callback is about 20 times slower on large inputs.
 *
 * @param str - base64 or base64url text
 * @returns decoded bytes
 * @throws {IsoCryptoInputError} for text that isn't valid base64 or base64url
 */
const fromBase64 = (str: string): Uint8ArrayBuffer => {
    let binary: string;
    try {
        binary = atob(base64standard(str));
    } catch (error) {
        throw platformError(IsoCryptoInputError, 'Text is not valid base64 or base64url', error);
    }
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) {
        bytes[i] = binary.codePointAt(i)!;
    }
    return bytes;
};

const toHex = (buf: Uint8ArrayBuffer): string =>
    [...buf].map(x => x.toString(HEX_SIZE).padStart(2, '0')).join('');
const fromHex = (str: string): Uint8ArrayBuffer => {
    if (!/^[\da-f]*$/iv.test(str)) {
        throw ownError(
            IsoCryptoInputError,
            'Hex text contains characters other than 0-9 and a-f',
            message => new TypeError(message)
        );
    }
    // Odd lengths imply a leading 0, e.g. from `bigint.toString(16)`
    const length = str.length % 2 ? str.length + 1 : str.length;
    return new Uint8Array(
        (str.padStart(length, '0').match(/.{2}/gv) ?? []).map(byte =>
            Number.parseInt(byte, HEX_SIZE)
        )
    );
};

const decodeRead = ({ encoding, text }: ReadInputText): Uint8ArrayBuffer => {
    if (encoding === 'raw') {
        return text;
    }
    if (encoding === 'utf8') {
        return encoder.encode(text);
    }
    return encoding === 'hex' ? fromHex(text) : fromBase64(text);
};

/**
 * Decodes the incoming text to a Uint8Array.
 *
 * Encoding of text is inferred as UTF-8 if not otherwise specified.
 *
 * @param input - text to decode
 * @returns decoded
 * @throws {IsoCryptoInputError} for input that isn't `InputText`, hex text with characters other than 0-9 and a-f (in
 * either case), or text that isn't valid base64 or base64url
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
 * @throws {IsoCryptoInputError} for an encoding other than `base64`, `base64url`, `hex` or `utf8`, or input `decode`
 * refuses
 */
export const encode = (
    input: InputText,
    encoding: Encoding | undefined = defaultEncoding
): string => {
    checkEncoding(encoding);
    const buffer = decode(input);

    if (encoding === 'utf8') {
        return decoder.decode(buffer);
    }
    if (encoding === 'hex') {
        return toHex(buffer);
    }

    const url = toBase64(buffer);
    return encoding === 'base64' ? base64standard(url) : url;
};
