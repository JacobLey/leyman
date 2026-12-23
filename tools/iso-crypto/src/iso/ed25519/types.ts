import type { InputText, Uint8ArrayBuffer } from '#internal/iso/lib/types.js';

/**
 * @import { IsoCryptoInputError } from '#internal/iso/lib/errors.js'
 */

/**
 * Generate a random Ed25519 private key.
 *
 * It is 32 random bytes, which a P-256 private key is too, but use a key of its own for each: one to sign, and another
 * for `open` or `eccDecrypt`.
 *
 * @returns random private key, 32 bytes (the "seed" of some libraries, whose private key is this and the public key)
 */
export declare const generateEd25519PrivateKey: () => Promise<Uint8ArrayBuffer>;

/**
 * Generate the public key of an Ed25519 private key.
 *
 * @param privateKey - private key, 32 bytes
 * @returns public key, 32 bytes
 * @rejects {IsoCryptoInputError} for a key of another length, or in a browser without Ed25519
 */
export declare const generateEd25519PublicKey: (privateKey: InputText) => Promise<Uint8ArrayBuffer>;

/**
 * Sign data with an Ed25519 private key, so that anyone with the public key can check who signed it.
 *
 * The same data can have a different signature each time, as Safari's do, and every one of them verifies. So don't use a
 * signature as an ID, or compare two of them: check each with `verifyEd25519`.
 *
 * @see {@link https://www.rfc-editor.org/rfc/rfc8032#section-5.1}
 *
 * @param params - required parameters
 * @param params.data - data to sign
 * @param params.privateKey - signer's private key, 32 bytes
 * @returns signature, 64 bytes
 * @rejects {IsoCryptoInputError} for a key of another length, or in a browser without Ed25519
 */
export declare const signEd25519: (params: {
    /**
     * Data to sign.
     */
    data: InputText;
    /**
     * Signer's private key, 32 bytes.
     */
    privateKey: InputText;
}) => Promise<Uint8ArrayBuffer>;

/**
 * Check an Ed25519 signature of data.
 *
 * Any signature that doesn't verify resolves `false`, whatever its length, and so does every signature for a public key
 * that is no point on the curve. So does one whose key or first half (`R`) is a point of small order or isn't written
 * the one way RFC 8032 encodes a point. No signer makes one, but some platforms accept it, and it can verify for data
 * nobody signed.
 *
 * @see {@link https://www.rfc-editor.org/rfc/rfc8032#section-5.1.7}
 *
 * @param params - required parameters
 * @param params.data - signed data
 * @param params.publicKey - signer's public key, 32 bytes
 * @param params.signature - signature to check
 * @returns whether the signature is the key's, of the data
 * @rejects {IsoCryptoInputError} for a key of another length, a signature given as text that isn't valid in its
 * encoding, or in a browser without Ed25519
 */
// eslint-disable-next-line unicorn/consistent-boolean-name -- Resolves a boolean, but named for the action, like WebCrypto's `verify`
export declare const verifyEd25519: (params: {
    /**
     * Signed data.
     */
    data: InputText;
    /**
     * Signer's public key, 32 bytes.
     */
    publicKey: InputText;
    /**
     * Signature to check.
     */
    signature: InputText;
}) => Promise<boolean>;
