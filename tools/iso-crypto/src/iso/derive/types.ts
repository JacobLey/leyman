import type { HashAlgorithm, InputText, Uint8ArrayBuffer } from '#internal/iso/lib/types.js';

/**
 * Options shared by every key derivation algorithm.
 */
interface BaseDeriveOptions {
    /**
     * Hash algorithm the derivation is built on, defaults to SHA256.
     */
    hash?: HashAlgorithm | undefined;
    /**
     * Size of the derived key in bits, defaults to 256. Must be a multiple of 8.
     */
    size?: number | undefined;
    /**
     * Allow an empty secret, as iso-crypto 4 did. Without it, an empty secret throws.
     *
     * For a key already derived from one. Anyone can compute it.
     */
    unsafeEmptySecret?: boolean | undefined;
}

/**
 * PBKDF2, for low-entropy secrets such as passwords.
 * Deliberately slow, which makes guessing the secret expensive.
 */
export interface Pbkdf2Options extends BaseDeriveOptions {
    algorithm?: 'PBKDF2' | undefined;
    /**
     * Number of iterations. Higher is slower, for both you and an attacker. In December 2026, OWASP recommended 600,000
     * with SHA256, 220,000 with SHA512 and 1,400,000 with SHA1.
     *
     * The same number derives the same key, so store it alongside the salt, and raise it for new keys as advice changes.
     */
    iterations: number;
    /**
     * HKDF only (throws for PBKDF2).
     */
    info?: undefined;
}

/**
 * HKDF, for secrets that are already high-entropy, such as an ECDH shared secret or a random key.
 * Fast, so not suitable for passwords.
 */
export interface HkdfOptions extends BaseDeriveOptions {
    algorithm: 'HKDF';
    /**
     * Context for the key, such as its purpose, so one secret can derive several unrelated keys.
     */
    info?: InputText | undefined;
    /**
     * PBKDF2 only (throws for HKDF).
     */
    iterations?: undefined;
}

/**
 * Derive a key of a fixed size from a secret.
 *
 * The result can be used as the `secret` of `encrypt`/`decrypt` with `{ hash: 'raw' }`.
 *
 * @param params - required parameters
 * @param params.secret - secret to derive the key from, such as a password
 * @param params.salt - random value stored alongside the result, so equal secrets derive different keys.
 * Use a new one (e.g. `randomBytes(16)`) per secret.
 * @param options - required for PBKDF2, for its `iterations`
 * @param [options.algorithm] - `PBKDF2` (default) for passwords, `HKDF` for high-entropy secrets
 * @param [options.hash] - hash algorithm, defaults to SHA256
 * @param [options.size] - size of the key in bits, defaults to 256
 * @param [options.iterations] - required for PBKDF2 (throws for HKDF). Store it alongside the salt.
 * @param [options.info] - HKDF only (throws for PBKDF2), context for the key
 * @param [options.unsafeEmptySecret] - allow an empty secret, as iso-crypto 4 did
 * @returns derived key
 */
export declare const deriveKey: (
    params: {
        /**
         * Secret to derive the key from, such as a password. Must not be empty.
         */
        secret: InputText;
        /**
         * Random value stored alongside the result, so equal secrets derive different keys.
         */
        salt: InputText;
    },
    options: HkdfOptions | Pbkdf2Options
) => Promise<Uint8ArrayBuffer>;
