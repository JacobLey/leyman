import type { Encryption, Uint8ArrayBuffer } from './types.js';
import {
    IsoCryptoDecryptionError,
    IsoCryptoInputError,
    ownError,
    platformError,
} from './errors.js';
import { GCM_TAG_BYTES } from './size-meta.js';

/**
 * Size of an AES block, and of a CBC or CTR IV.
 */
const BLOCK_BYTES = 16;

/**
 * Check GCM content holds a whole authentication tag.
 *
 * Web Crypto rejects shorter content, but `node:crypto` takes it as a truncated tag, which authenticates with far less
 * security, so both builds check first.
 *
 * @param encryption - encryption algorithm
 * @param content - encrypted content, ending with the tag for GCM
 * @throws {IsoCryptoDecryptionError} for GCM content shorter than its tag
 */
export const checkTagLength = (encryption: Encryption, content: Uint8ArrayBuffer): void => {
    if (encryption.mode === 'GCM' && content.byteLength < GCM_TAG_BYTES) {
        throw ownError(
            IsoCryptoDecryptionError,
            `AES-GCM content is shorter than its ${GCM_TAG_BYTES} byte authentication tag`,
            // What iso-crypto 3 threw on both builds, as Web Crypto does
            message => new DOMException(message, 'OperationError')
        );
    }
};

/**
 * Message for an IV of the wrong size, if it is: GCM takes an IV of any size but 0, CBC and CTR only a block.
 *
 * @param encryption - encryption algorithm
 * @param iv - initialization vector
 * @returns message, or `null` for an IV of a valid size
 */
const ivSizeMessage = (encryption: Encryption, iv: Uint8ArrayBuffer): string | null => {
    const name = `AES-${encryption.size}-${encryption.mode}`;
    if (encryption.mode === 'GCM') {
        return iv.byteLength === 0 ? `${name} needs an IV of at least 1 byte, got 0` : null;
    }
    return iv.byteLength === BLOCK_BYTES
        ? null
        : `${name} needs a ${BLOCK_BYTES} byte IV, got ${iv.byteLength}`;
};

/**
 * Error for a decryption the platform refused.
 *
 * Web Crypto refuses an IV of the wrong size with the same `OperationError` as content that fails to decrypt, so the
 * IV is checked here to tell them apart. Only GCM and CBC fail to decrypt: CTR decrypts any content.
 *
 * @param encryption - encryption algorithm
 * @param iv - initialization vector
 * @param content - encrypted content
 * @param cause - the platform's error
 * @returns error to throw
 */
export const decryptionError = (
    encryption: Encryption,
    iv: Uint8ArrayBuffer,
    content: Uint8ArrayBuffer,
    cause: unknown
): IsoCryptoDecryptionError | IsoCryptoInputError => {
    const ivMessage = ivSizeMessage(encryption, iv);
    if (ivMessage !== null) {
        return platformError(IsoCryptoInputError, ivMessage, cause);
    }
    const name = `AES-${encryption.size}-${encryption.mode}`;
    if (encryption.mode === 'GCM') {
        return platformError(
            IsoCryptoDecryptionError,
            `${name} content failed authentication: the content, IV, secret or additional data differ from ` +
                'what was encrypted',
            cause
        );
    }
    if (content.byteLength === 0 || content.byteLength % BLOCK_BYTES !== 0) {
        return platformError(
            IsoCryptoDecryptionError,
            `${name} content must be whole ${BLOCK_BYTES} byte blocks, got ${content.byteLength} bytes`,
            cause
        );
    }
    return platformError(
        IsoCryptoDecryptionError,
        `${name} content has invalid padding: the content or secret differ from what was encrypted`,
        cause
    );
};
