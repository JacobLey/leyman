import type { Encryption, Hash, Uint8ArrayBuffer } from './types.js';
import { fixBytes } from './bytes-length.js';
import { IsoCryptoInputError, ownError } from './errors.js';
import { isFlagOn } from './options.js';
import { encryptionMeta } from './size-meta.js';
import { Algorithms } from './types.js';

/**
 * Read the `unsafeFitKey` option of `encrypt` and `decrypt`.
 *
 * @param unsafeFitKey - option the caller passed
 * @param encryption - encryption algorithm
 * @returns whether to fit a key of the wrong size
 * @throws {IsoCryptoInputError} unless it is a boolean or `undefined`, and for `true` with GCM, which never fitted one
 */
export const isKeyFitted = (unsafeFitKey: unknown, encryption: Encryption): boolean => {
    const isFitted = isFlagOn(unsafeFitKey, 'unsafeFitKey');
    if (isFitted && encryption.mode === 'GCM') {
        throw ownError(
            IsoCryptoInputError,
            'unsafeFitKey is only for AES-CBC and AES-CTR: AES-GCM always needs a key of its own size',
            message => new TypeError(message)
        );
    }
    return isFitted;
};

/**
 * Fit a secret (after hashing) to the key size of the encryption algorithm.
 *
 * A raw secret must be exactly the key size, and a hash must be at least as long (longer hashes are trimmed, which
 * keeps their strength). Padding either would silently weaken the key.
 *
 * With `unsafeFitKey`, a short secret has 0s prepended, and a long one has its start stripped, whatever it is, as
 * iso-crypto 4 did for CBC and CTR.
 *
 * @param secret - secret, hashed unless `hash` is `'raw'`
 * @param encryption - encryption algorithm
 * @param hash - hash algorithm applied to the secret
 * @param shouldFit - whether to fit a secret of the wrong size
 * @returns key of the algorithm's size
 * @throws {IsoCryptoInputError} when a raw key is not the key size, or the hash is shorter than it, unless `shouldFit`
 */
export const fitKey = (
    secret: Uint8ArrayBuffer,
    encryption: Encryption,
    hash: Hash,
    shouldFit: boolean
): Uint8ArrayBuffer => {
    const { secret: bytes } = encryptionMeta(encryption);
    const isRightSize =
        hash === Algorithms.RAW ? secret.byteLength === bytes : secret.byteLength >= bytes;

    if (!shouldFit && !isRightSize) {
        const needs = `AES-${encryption.size}-${encryption.mode} needs a ${bytes} byte key, `;
        const found =
            hash === Algorithms.RAW
                ? `got ${secret.byteLength}. Derive one with \`deriveKey\`, or hash the secret.`
                : `but the hash is only ${secret.byteLength} bytes. Use a longer hash.`;
        const optIn =
            encryption.mode === 'GCM'
                ? ''
                : ' To fit the key as iso-crypto 4 did, pass the option unsafeFitKey: true.';
        throw ownError(
            IsoCryptoInputError,
            needs + found + optIn,
            message => new RangeError(message)
        );
    }

    return fixBytes(secret, bytes);
};
