import type { Encryption, Uint8ArrayBuffer } from '#internal/iso/lib/types.js';

/**
 * What both directions of AES take: bytes already read, checked and copied.
 *
 * The IV is the caller's to choose, so this is for iso-crypto alone. GCM is broken by one IV used twice with the same
 * key, so no public function takes an IV to encrypt with.
 */
interface AesParams {
    /**
     * Data to encrypt, or encrypted content to decrypt.
     */
    readonly content: Uint8ArrayBuffer;
    /**
     * Key of exactly the encryption algorithm's size.
     */
    readonly key: Uint8ArrayBuffer;
    /**
     * Initialization vector.
     */
    readonly iv: Uint8ArrayBuffer;
    /**
     * Additional authenticated data, only ever given for GCM.
     */
    readonly additionalData?: Uint8ArrayBuffer | undefined;
}

/**
 * Encrypt with AES.
 *
 * @param params - data, key, IV and additional data
 * @param encryption - encryption algorithm
 * @returns encrypted content, followed by the authentication tag for GCM
 */
export declare const aesEncrypt: (
    params: AesParams,
    encryption: Encryption
) => Promise<Uint8ArrayBuffer>;

/**
 * Decrypt with AES.
 *
 * @param params - encrypted content, key, IV and additional data
 * @param encryption - encryption algorithm
 * @param toError - makes the error for content the platform refused to decrypt, from the platform's error
 * @returns decrypted data
 */
export declare const aesDecrypt: (
    params: AesParams,
    encryption: Encryption,
    toError: (cause: unknown) => Error
) => Promise<Uint8ArrayBuffer>;
