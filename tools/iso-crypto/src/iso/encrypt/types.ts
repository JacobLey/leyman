import type { Encryption, Hash, InputText, Uint8ArrayBuffer } from '#internal/iso/lib/types.js';

/**
 * @import { IsoCryptoDecryptionError, IsoCryptoInputError } from '#internal/iso/lib/errors.js'
 */

/**
 * Encrypt the incoming content using the specified encryption and hashing algorithms.
 *
 * @param params - required parameters
 * @param params.data - content to encrypt
 * @param params.secret - secret key for encryption
 * @param [options] - optional
 * @param [options.encryption] - encryption algorithm to use, defaults to `aes-256-gcm`
 * @param [options.additionalData] - GCM only, data to authenticate but not encrypt
 * @param [options.hash] - Hash algorithm to use to fit secret to the required key size.
 * Defaults to SHA256. Set to `'raw'` to avoid hashing, for a key of exactly the algorithm's size.
 * @param [options.unsafeFitKey] - CBC and CTR only, fit a key of the wrong size as iso-crypto 4 did
 * @param [options.unsafeEmptySecret] - allow an empty secret, as iso-crypto 4 did
 * @returns encrypted text and accompanying initialization vector.
 * For `GCM`, the encrypted text ends with the 16 byte authentication tag.
 */
export declare const encrypt: (
    params: {
        /**
         * Content to encrypt.
         */
        data: InputText;
        /**
         * Secret key for encryption. Must not be empty.
         */
        secret: InputText;
    },
    options?: {
        /**
         * Encryption algorithm to use, defaults to `aes-256-gcm`.
         */
        encryption?: Encryption | undefined;
        /**
         * Additional authenticated data, GCM only (throws for other modes). It is not encrypted or part of the
         * output, but decryption rejects unless given the same value, e.g. to bind a ciphertext to a record ID.
         */
        additionalData?: InputText | undefined;
        /**
         * Hash algorithm to use to fit secret to the required key size.
         * Defaults to SHA256. Set to `'raw'` to avoid hashing.
         */
        hash?: Hash | undefined;
        /**
         * CBC and CTR only (throws for GCM): fit a raw key of the wrong size, or a hash shorter than the key, as
         * iso-crypto 4 did, by adding zeros to its start or dropping its first bytes. Without it, either throws.
         *
         * For data already encrypted with such a key. Zeros added to a short key make it easy to guess.
         */
        unsafeFitKey?: boolean | undefined;
        /**
         * Allow an empty secret, as iso-crypto 4 did. Without it, an empty secret throws.
         *
         * For data already encrypted with one. Anyone can compute that key.
         */
        unsafeEmptySecret?: boolean | undefined;
    }
) => Promise<{
    encrypted: Uint8ArrayBuffer;
    iv: Uint8ArrayBuffer;
}>;

/**
 * Decrypt the content using the specified encryption and hashing algorithms.
 *
 * Ensure that encryption + hashing algorithms used match those used when initially encrypting the data.
 *
 * @param params - required parameters
 * @param params.encrypted - encrypted content, see output of `encrypt`
 * @param params.iv - initialization vector used during encryption, see output of `encrypt`
 * @param params.secret - secret key for encryption
 * @param [options] - optional
 * @param [options.encryption] - encryption algorithm to use, defaults to `aes-256-gcm`
 * Pass `unsafeLegacyEncryption` for data encrypted with the default before iso-crypto 3 (`aes-256-ctr`).
 * @param [options.additionalData] - GCM only, data to authenticate but not encrypt
 * @param [options.hash] - hash algorithm to use to fit secret to the required key size.
 * Defaults to SHA256. Set to `'raw'` to avoid hashing, for a key of exactly the algorithm's size.
 * @param [options.unsafeFitKey] - CBC and CTR only, fit a key of the wrong size as iso-crypto 4 did
 * @param [options.unsafeEmptySecret] - allow an empty secret, as iso-crypto 4 did
 * @returns decrypted content
 * @rejects {IsoCryptoDecryptionError} when the content fails to decrypt: for `GCM`, the encrypted content, IV, secret
 * or additional data differ from what was encrypted, and for `CBC`, the content isn't whole blocks or its padding is
 * invalid. With any, the IV has the wrong size, or the content or IV is text that isn't valid in its encoding
 * @rejects {IsoCryptoInputError} for a secret or an option that can't be used
 */
export declare const decrypt: (
    params: {
        /**
         * Encrypted data.
         */
        encrypted: InputText;
        /**
         * Random initialization vector created with original encryption.
         */
        iv: InputText;
        /**
         * Secret key for encryption. Must not be empty.
         */
        secret: InputText;
    },
    options?: {
        /**
         * Encryption algorithm to use, defaults to `aes-256-gcm`.
         * Pass `unsafeLegacyEncryption` for data encrypted with the default before iso-crypto 3 (`aes-256-ctr`).
         */
        encryption?: Encryption | undefined;
        /**
         * Additional authenticated data, GCM only (throws for other modes). It is not encrypted or part of the
         * output, but decryption rejects unless given the same value, e.g. to bind a ciphertext to a record ID.
         */
        additionalData?: InputText | undefined;
        /**
         * Hash algorithm to use to fit secret to the required key size.
         * Defaults to SHA256. Set to `'raw'` to avoid hashing.
         */
        hash?: Hash | undefined;
        /**
         * CBC and CTR only (throws for GCM): fit a raw key of the wrong size, or a hash shorter than the key, as
         * iso-crypto 4 did, by adding zeros to its start or dropping its first bytes. Without it, either throws.
         *
         * For data already encrypted with such a key. Zeros added to a short key make it easy to guess.
         */
        unsafeFitKey?: boolean | undefined;
        /**
         * Allow an empty secret, as iso-crypto 4 did. Without it, an empty secret throws.
         *
         * For data already encrypted with one. Anyone can compute that key.
         */
        unsafeEmptySecret?: boolean | undefined;
    }
) => Promise<Uint8ArrayBuffer>;
