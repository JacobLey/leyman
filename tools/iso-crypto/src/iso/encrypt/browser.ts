import type { Encryption, Uint8ArrayBuffer } from '#internal/iso/lib/types.js';
import type * as Encrypt from './types.js';
import { decodeCopy } from '#encode';
import { hash } from '#hash';
import { decodeAdditionalData } from '#internal/iso/lib/additional-data.js';
import { checkTagLength, decryptionError } from '#internal/iso/lib/decrypt-errors.js';
import { IsoCryptoInputError, platformError } from '#internal/iso/lib/errors.js';
import { fitKey } from '#internal/iso/lib/fit-key.js';
import { checkOptions, checkParams, readEncryption, readHash } from '#internal/iso/lib/options.js';
import { encryptionMeta } from '#internal/iso/lib/size-meta.js';
import { subtleCrypto } from '#internal/iso/lib/subtle.js';
import { defaultEncryption, defaultHash } from '#internal/iso/lib/types.js';
import { randomBytes } from '#random';

/**
 * Bits of the CTR counter block that increment, as opposed to a fixed nonce.
 * All 128 matches `node:crypto`, which carries across the entire block.
 */
const CTR_COUNTER_BITS = 128;

const encryptionToAlgorithm = (encryption: Encryption): { name: string; length: number } => ({
    name: `${encryption.cipher}-${encryption.mode}`,
    // Only read by CTR
    length: CTR_COUNTER_BITS,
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
        return await subtle.importKey('raw', key, encryptionToAlgorithm(encryption).name, false, [
            usage,
        ]);
    } catch (error) {
        throw platformError(
            IsoCryptoInputError,
            `AES-${encryption.size}-${encryption.mode} is not supported by this platform's Web Crypto`,
            error
        );
    }
};

export const encrypt: (typeof Encrypt)['encrypt'] = async (params, options = {}) => {
    const { data, secret } = checkParams(params, "encrypt's params");
    checkOptions(options, "encrypt's options");
    const {
        encryption: encryptionOption = defaultEncryption,
        hash: hashOption = defaultHash,
        additionalData,
    } = options;
    const encryption = readEncryption(encryptionOption);
    const hashAlgorithm = readHash(hashOption);
    const sizes = encryptionMeta(encryption);
    const algorithm = encryptionToAlgorithm(encryption);
    const aad = decodeAdditionalData(encryption, additionalData);
    const decodedSecret = decodeCopy(secret);
    const decodedData = decodeCopy(data);

    const [iv, secretHash] = await Promise.all([
        randomBytes(sizes.iv),
        hash(decodedSecret, hashAlgorithm),
    ]);

    const key = await importKey(
        fitKey(secretHash, encryption, hashAlgorithm),
        encryption,
        'encrypt'
    );

    const encrypted = await subtleCrypto().encrypt(
        {
            ...algorithm,
            counter: iv,
            iv,
            ...(aad && { additionalData: aad }),
        },
        key,
        decodedData
    );

    return {
        encrypted: new Uint8Array(encrypted),
        iv,
    };
};
export const decrypt: (typeof Encrypt)['decrypt'] = async (params, options = {}) => {
    const { encrypted, iv, secret } = checkParams(params, "decrypt's params");
    checkOptions(options, "decrypt's options");
    const {
        encryption: encryptionOption = defaultEncryption,
        hash: hashOption = defaultHash,
        additionalData,
    } = options;
    const encryption = readEncryption(encryptionOption);
    const hashAlgorithm = readHash(hashOption);
    const algorithm = encryptionToAlgorithm(encryption);
    const aad = decodeAdditionalData(encryption, additionalData);
    const decodedSecret = decodeCopy(secret);
    const decodedIv = decodeCopy(iv);
    const content = decodeCopy(encrypted);

    const hashedSecret = await hash(decodedSecret, hashAlgorithm);

    const key = await importKey(
        fitKey(hashedSecret, encryption, hashAlgorithm),
        encryption,
        'decrypt'
    );
    checkTagLength(encryption, content);

    try {
        const decrypted = await subtleCrypto().decrypt(
            {
                ...algorithm,
                counter: decodedIv,
                iv: decodedIv,
                ...(aad && { additionalData: aad }),
            },
            key,
            content
        );
        return new Uint8Array(decrypted);
    } catch (error) {
        throw decryptionError(encryption, decodedIv, content, error);
    }
};
