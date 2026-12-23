import type { Curve, InputText, Uint8ArrayBuffer } from './iso/lib/types.js';
import { decodeCopy } from '#encode';
import * as Compression from './iso/ecc/compression.js';

/**
 * @import { IsoCryptoInputError } from './iso/lib/errors.js'
 */

export * from '#ecc';
export type { Curve } from './iso/lib/types.js';

/**
 * Compress an ECC Public Key.
 *
 * Idempotent, accepts an already compressed key and will return a copy of it.
 *
 * "Compressed" public keys are effectively ~50% the size of the original key.
 *
 * @param publicKey - public key to compress
 * @param [curve] - curve algorithm, defaults to p256
 * @returns compressed public key, on memory of its own
 * @throws {IsoCryptoInputError} for a key that isn't a compressed or uncompressed key for the curve (one in hybrid form
 * among them), a curve other than p256, p384 or p521, or input `decode` refuses
 */
export const compressEccPublicKey = (publicKey: InputText, curve?: Curve): Uint8ArrayBuffer =>
    Compression.compressEccPublicKey(decodeCopy(publicKey), curve);

/**
 * Decompress an ECC Public Key.
 *
 * Idempotent, accepts an already "uncompressed" key and will return a copy of it.
 *
 * @param publicKey - public key to decompress
 * @param [curve] - curve algorithm, defaults to p256
 * @returns uncompressed public key, on memory of its own
 * @throws {IsoCryptoInputError} if a compressed key isn't a point on the curve, for a key that isn't a compressed or
 * uncompressed key for the curve (one in hybrid form among them), a curve other than p256, p384 or p521, or input
 * `decode` refuses
 */
export const decompressEccPublicKey = (publicKey: InputText, curve?: Curve): Uint8ArrayBuffer =>
    Compression.decompressEccPublicKey(decodeCopy(publicKey), curve);
