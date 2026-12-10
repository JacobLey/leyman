import type { InputText, Uint8ArrayBuffer } from '#internal/iso/lib/types.js';
import { decode, encode } from '#encode';
import { padBytes } from '#internal/iso/lib/bytes-length.js';
import { curves, deriveYCoordinate } from '#internal/iso/lib/math.js';
import { checkCurve } from '#internal/iso/lib/options.js';
import { eccMeta } from '#internal/iso/lib/size-meta.js';
import { defaultCurve } from '#internal/iso/lib/types.js';
import { publicKeyForm } from './validation.js';

/**
 * @import { IsoCryptoInputError } from '#internal/iso/lib/errors.js'
 */

const HEX_SIZE = 16;
const DECOMPRESSED_KEY_PREFIX = 4;
const EVEN_KEY_PREFIX = 2;
const ODD_KEY_PREFIX = 3;

/**
 * Compress an ECC Public Key.
 *
 * Idempotent, accepts an already compressed key and will return it unchanged.
 *
 * "Compressed" public keys are effectively ~50% the size of the original key.
 *
 * @param publicKey - public key to compress
 * @param [curve] - curve algorithm, defaults to p256
 * @returns compressed public key
 * @throws {IsoCryptoInputError} for a key that isn't a compressed or uncompressed key for the curve (one in hybrid form
 * among them), a curve other than p256, p384 or p521, or input `decode` refuses
 */
export const compressEccPublicKey = (
    publicKey: InputText,
    curve = defaultCurve
): Uint8ArrayBuffer => {
    checkCurve(curve);
    const decoded = decode(publicKey);
    const { bytes } = eccMeta(curve);
    if (publicKeyForm(decoded, bytes) === 'compressed') {
        return decoded;
    }
    const x = decoded.slice(1, bytes + 1);
    const odd = decoded.at(-1)! & 1;
    return new Uint8Array([EVEN_KEY_PREFIX + odd, ...x]);
};

/**
 * Decompress an ECC Public Key.
 *
 * Idempotent, accepts an already "uncompressed" key and will return it unchanged.
 *
 * @param publicKey - public key to decompress
 * @param [curve] - curve algorithm, defaults to p256
 * @returns uncompressed public key
 * @throws {IsoCryptoInputError} if a compressed key isn't a point on the curve, for a key that isn't a compressed or
 * uncompressed key for the curve (one in hybrid form among them), a curve other than p256, p384 or p521, or input
 * `decode` refuses
 */
export const decompressEccPublicKey = (
    publicKey: InputText,
    curve = defaultCurve
): Uint8ArrayBuffer => {
    checkCurve(curve);
    const decoded = decode(publicKey);
    const { bytes } = eccMeta(curve);
    if (publicKeyForm(decoded, bytes) === 'uncompressed') {
        return decoded;
    }
    const x = decoded.slice(1);
    const isOdd = decoded[0] === ODD_KEY_PREFIX;
    const y = deriveYCoordinate(BigInt(`0x${encode(x, 'hex')}`), isOdd, curves[curve]);
    const decodedY = decode({ text: y.toString(HEX_SIZE), encoding: 'hex' });
    return new Uint8Array([DECOMPRESSED_KEY_PREFIX, ...x, ...padBytes(decodedY, bytes)]);
};
