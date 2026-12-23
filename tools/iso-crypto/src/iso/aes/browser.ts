import type { Encryption, Uint8ArrayBuffer } from '#internal/iso/lib/types.js';
import type * as Aes from './types.js';
import { checkTagLength } from '#internal/iso/lib/decrypt-errors.js';
import { IsoCryptoInputError, platformError } from '#internal/iso/lib/errors.js';
import { subtleCrypto } from '#internal/iso/lib/subtle.js';

/**
 * Bits of the CTR counter block that increment, as opposed to a fixed nonce.
 * All 128 matches `node:crypto`, which carries across the entire block.
 */
const CTR_COUNTER_BITS = 128;

const algorithmName = ({ cipher, mode }: Encryption): string => `${cipher}-${mode}`;

/**
 * Web Crypto's parameters for an encryption algorithm. Each mode reads the members it knows, and ignores the rest.
 *
 * @param encryption - cipher, mode and key size
 * @param iv - initialization vector, which CTR calls its counter
 * @param additionalData - additional authenticated data, if any
 * @returns what `encrypt` and `decrypt` of `crypto.subtle` take
 */
const algorithmParams = (
    encryption: Encryption,
    iv: Uint8ArrayBuffer,
    additionalData: Uint8ArrayBuffer | undefined
): AesCbcParams | AesCtrParams | AesGcmParams => ({
    name: algorithmName(encryption),
    // Only read by CTR
    length: CTR_COUNTER_BITS,
    counter: iv,
    iv,
    ...(additionalData && { additionalData }),
});

/**
 * Import an AES key.
 *
 * @param key - key of the algorithm's size
 * @param encryption - encryption algorithm
 * @param usage - what the key is for
 * @returns key for Web Crypto
 * @rejects {IsoCryptoInputError} for a key size the platform doesn't support, as Chromium-based browsers don't support
 * 192-bit keys
 */
const importKey = async (
    key: Uint8ArrayBuffer,
    encryption: Encryption,
    usage: KeyUsage
): Promise<CryptoKey> => {
    const subtle = subtleCrypto();
    try {
        return await subtle.importKey('raw', key, algorithmName(encryption), false, [usage]);
    } catch (error) {
        throw platformError(
            IsoCryptoInputError,
            `AES-${encryption.size}-${encryption.mode} is not supported by this platform's Web Crypto`,
            error
        );
    }
};

export const aesEncrypt: (typeof Aes)['aesEncrypt'] = async (
    { content, key, iv, additionalData },
    encryption
) => {
    const cryptoKey = await importKey(key, encryption, 'encrypt');
    const encrypted = await subtleCrypto().encrypt(
        algorithmParams(encryption, iv, additionalData),
        cryptoKey,
        content
    );
    return new Uint8Array(encrypted);
};

export const aesDecrypt: (typeof Aes)['aesDecrypt'] = async (
    { content, key, iv, additionalData },
    encryption,
    toError
) => {
    const cryptoKey = await importKey(key, encryption, 'decrypt');
    checkTagLength(encryption, content);

    try {
        const decrypted = await subtleCrypto().decrypt(
            algorithmParams(encryption, iv, additionalData),
            cryptoKey,
            content
        );
        return new Uint8Array(decrypted);
    } catch (error) {
        throw toError(error);
    }
};
