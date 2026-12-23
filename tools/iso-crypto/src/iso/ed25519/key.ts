import type { InputText, Uint8ArrayBuffer } from '#internal/iso/lib/types.js';
import { decode, decodeCopy } from '#encode';
import { concatBytes } from '#internal/iso/lib/bytes-length.js';
import { IsoCryptoInputError, ownError } from '#internal/iso/lib/errors.js';

/**
 * Size of a private key and of a public key.
 */
export const KEY_BYTES = 32;

/**
 * Read a key, checking its length, which `node:crypto` and Web Crypto refuse with different errors.
 *
 * @param key - key the caller passed
 * @param kind - which key it is, as the error names it
 * @returns the key, on memory of its own
 * @throws {IsoCryptoInputError} unless it is 32 bytes
 */
export const readKey = (key: InputText, kind: 'private' | 'public'): Uint8ArrayBuffer => {
    const decoded = decodeCopy(key);
    if (decoded.byteLength !== KEY_BYTES) {
        throw ownError(
            IsoCryptoInputError,
            `Ed25519 ${kind} key must be ${KEY_BYTES} bytes, got ${decoded.byteLength}`
        );
    }
    return decoded;
};

/**
 * What PKCS #8 has before the 32 bytes of an Ed25519 private key.
 *
 * @see {@link https://www.rfc-editor.org/rfc/rfc8410#section-7}
 */
const PKCS8_PREFIX = decode({ text: '302e020100300506032b657004220420', encoding: 'hex' });

/**
 * A private key in PKCS #8, the one form both platforms import without the public key.
 *
 * @param privateKey - private key, 32 bytes
 * @returns DER encoding
 */
export const toPkcs8 = (privateKey: Uint8ArrayBuffer): Uint8ArrayBuffer =>
    concatBytes(PKCS8_PREFIX, privateKey);
