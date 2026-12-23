import type { CipherGCM, CipherGCMOptions, DecipherGCM } from 'node:crypto';
import type { Encryption, Uint8ArrayBuffer } from '#internal/iso/lib/types.js';
import type * as Aes from './types.js';
import { createCipheriv, createDecipheriv } from 'node:crypto';
import { checkTagLength } from '#internal/iso/lib/decrypt-errors.js';
import { GCM_TAG_BYTES } from '#internal/iso/lib/size-meta.js';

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
 * authenticates with far less security than the browser build gives. `aesDecrypt`
 * already passes exactly the last 16 bytes, after `checkTagLength`, so this is a
 * second guard, in the cipher itself.
 *
 * @param encryption - the encryption in use
 * @returns cipher options pinning the tag length for GCM, otherwise none
 */
const gcmOptions = (encryption: Encryption): CipherGCMOptions | undefined =>
    encryption.mode === 'GCM' ? { authTagLength: GCM_TAG_BYTES } : undefined;

export const aesEncrypt: (typeof Aes)['aesEncrypt'] = async (
    { content, key, iv, additionalData },
    encryption
) => {
    const cipher = createCipheriv(encryptionToCipher(encryption), key, iv, gcmOptions(encryption));

    if (additionalData) {
        (cipher as CipherGCM).setAAD(additionalData);
    }
    const encrypted = mergeUint8Array(cipher.update(content), cipher.final());

    // Matches Web Crypto, which appends the authentication tag to the encrypted content
    return encryption.mode === 'GCM'
        ? mergeUint8Array(encrypted, (cipher as CipherGCM).getAuthTag())
        : encrypted;
};

export const aesDecrypt: (typeof Aes)['aesDecrypt'] = async (
    { content, key, iv, additionalData },
    encryption,
    toError
) => {
    checkTagLength(encryption, content);

    try {
        // Throws for an IV of the wrong size
        const decipher = createDecipheriv(
            encryptionToCipher(encryption),
            key,
            iv,
            gcmOptions(encryption)
        );

        let ciphertext = content;
        if (encryption.mode === 'GCM') {
            if (additionalData) {
                (decipher as DecipherGCM).setAAD(additionalData);
            }
            (decipher as DecipherGCM).setAuthTag(content.subarray(-GCM_TAG_BYTES));
            ciphertext = content.subarray(0, -GCM_TAG_BYTES);
        }

        // Throws for GCM if the content or tag was altered, and for CBC if the padding is invalid
        return mergeUint8Array(decipher.update(ciphertext), decipher.final());
    } catch (error) {
        throw toError(error);
    }
};
