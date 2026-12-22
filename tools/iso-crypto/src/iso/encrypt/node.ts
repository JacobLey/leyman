import type { CipherGCM, CipherGCMOptions, DecipherGCM } from 'node:crypto';
import type { Encryption, Uint8ArrayBuffer } from '#internal/iso/lib/types.js';
import type * as Encrypt from './types.js';
import { createCipheriv, createDecipheriv } from 'node:crypto';
import { decodeCopy } from '#encode';
import { hash } from '#hash';
import { decodeAdditionalData } from '#internal/iso/lib/additional-data.js';
import { checkTagLength, decryptionError } from '#internal/iso/lib/decrypt-errors.js';
import { fitKey } from '#internal/iso/lib/fit-key.js';
import { checkOptions, checkParams, readEncryption, readHash } from '#internal/iso/lib/options.js';
import { encryptionMeta, GCM_TAG_BYTES } from '#internal/iso/lib/size-meta.js';
import { defaultEncryption, defaultHash } from '#internal/iso/lib/types.js';
import { randomBytes } from '#random';

const encryptionToCipher = (encryption: Encryption): string =>
    `${encryption.cipher}-${encryption.size}-${encryption.mode}`;

const mergeUint8Array = (a: Uint8ArrayBuffer, b: Uint8ArrayBuffer): Uint8ArrayBuffer => {
    const merged = new Uint8Array(a.length + b.length);

    merged.set(a, 0);
    merged.set(b, a.length);

    return merged;
};

/**
 * Fixes the GCM tag at the full 16 bytes Web Crypto uses by default. Without it,
 * Node 22 and 24 accept a truncated 4, 8 or 12 byte tag in `setAuthTag`, which
 * authenticates with far less security than the browser build gives. `decrypt`
 * already passes exactly the last 16 bytes, after `checkTagLength`, so this is a
 * second guard, in the cipher itself.
 *
 * @param encryption - the encryption in use
 * @returns cipher options pinning the tag length for GCM, otherwise none
 */
const gcmOptions = (encryption: Encryption): CipherGCMOptions | undefined =>
    encryption.mode === 'GCM' ? { authTagLength: GCM_TAG_BYTES } : undefined;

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
    const aad = decodeAdditionalData(encryption, additionalData);
    const decodedSecret = decodeCopy(secret);
    const decodedData = decodeCopy(data);

    const [iv, secretHash] = await Promise.all([
        randomBytes(sizes.iv),
        hash(decodedSecret, hashAlgorithm),
    ]);

    const cipher = createCipheriv(
        encryptionToCipher(encryption),
        fitKey(secretHash, encryption, hashAlgorithm),
        iv,
        gcmOptions(encryption)
    );

    if (aad) {
        (cipher as CipherGCM).setAAD(aad);
    }
    const encrypted = mergeUint8Array(cipher.update(decodedData), cipher.final());

    return {
        // Matches Web Crypto, which appends the authentication tag to the encrypted content
        encrypted:
            encryption.mode === 'GCM'
                ? mergeUint8Array(encrypted, (cipher as CipherGCM).getAuthTag())
                : encrypted,
        iv,
    } as const;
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
    const aad = decodeAdditionalData(encryption, additionalData);
    const decodedSecret = decodeCopy(secret);
    const decodedIv = decodeCopy(iv);
    const content = decodeCopy(encrypted);

    const hashedSecret = await hash(decodedSecret, hashAlgorithm);
    const key = fitKey(hashedSecret, encryption, hashAlgorithm);
    checkTagLength(encryption, content);

    try {
        // Throws for an IV of the wrong size
        const decipher = createDecipheriv(
            encryptionToCipher(encryption),
            key,
            decodedIv,
            gcmOptions(encryption)
        );

        let ciphertext = content;
        if (encryption.mode === 'GCM') {
            if (aad) {
                (decipher as DecipherGCM).setAAD(aad);
            }
            (decipher as DecipherGCM).setAuthTag(content.subarray(-GCM_TAG_BYTES));
            ciphertext = content.subarray(0, -GCM_TAG_BYTES);
        }

        // Throws for GCM if the content or tag was altered, and for CBC if the padding is invalid
        return mergeUint8Array(decipher.update(ciphertext), decipher.final());
    } catch (error) {
        throw decryptionError(encryption, decodedIv, content, error);
    }
};
