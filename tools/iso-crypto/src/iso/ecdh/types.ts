import type { Curve, InputText, Uint8ArrayBuffer } from '#internal/iso/lib/types.js';

/**
 * @import { IsoCryptoInputError } from '#internal/iso/lib/errors.js'
 */

/**
 * One party of an ECDH key agreement: a private key, already read.
 */
export interface EcdhParty {
    /**
     * Public key of the private key.
     *
     * @param format - whether to leave out the y coordinate, but for its parity
     * @returns the point's bytes, starting with the prefix of the form
     */
    readonly getPublicKey: (format: 'compressed' | 'uncompressed') => Uint8ArrayBuffer;
    /**
     * Shared secret with another party, the x coordinate of the point both compute. The public key is read before the
     * promise is returned.
     *
     * @param publicKey - the other party's public key, compressed or uncompressed
     * @returns shared secret, as long as a coordinate of the curve
     * @rejects {IsoCryptoInputError} for a public key that isn't a compressed or uncompressed key for the curve, or
     * isn't a point on it
     */
    readonly computeSecret: (publicKey: InputText) => Promise<Uint8ArrayBuffer>;
}

/**
 * Read a private key to agree on shared secrets with.
 *
 * @param privateKey - private key, a big-endian integer of any length
 * @param curve - curve the key is on
 * @returns the key's public key, and its shared secrets
 * @throws {IsoCryptoInputError} for a key outside the curve's range
 */
export declare const ecdhParty: (privateKey: InputText, curve: Curve) => EcdhParty;
