import type { Curve, Uint8ArrayBuffer } from '#internal/iso/lib/types.js';
import { encode } from '#encode';
import { IsoCryptoInputError, ownError, platformError } from '#internal/iso/lib/errors.js';
import { curves, isOnCurve, NOT_ON_CURVE } from '#internal/iso/lib/math.js';
import { checkCurve } from '#internal/iso/lib/options.js';
import { eccMeta } from '#internal/iso/lib/size-meta.js';

const EVEN_KEY_PREFIX = 2;
const ODD_KEY_PREFIX = 3;

const UNCOMPRESSED_KEY_PREFIX = 4;
const HYBRID_EVEN_KEY_PREFIX = 6;
const HYBRID_ODD_KEY_PREFIX = 7;

/**
 * Message for a public key in hybrid form.
 */
const HYBRID_PUBLIC_KEY =
    'Public key is in hybrid form (prefix 06 or 07), which iso-crypto does not support: give it compressed or ' +
    'uncompressed';

/**
 * Error for a public key that isn't a compressed or uncompressed key. iso-crypto 3 refused some such keys itself,
 * with a plain `Error`, so the legacy error is one for every such key.
 *
 * @param message - what is wrong with the key
 * @returns error to throw
 */
const invalidPublicKey = (message: string): IsoCryptoInputError =>
    ownError(IsoCryptoInputError, message, text => new Error(text));

/**
 * The form of a public key, which every function that takes one checks before anything else reads it: compressed (an
 * even or odd prefix, then the x coordinate) or uncompressed (the uncompressed prefix, then both coordinates). Either
 * may still not be a point on the curve.
 *
 * SEC 1 converts only those two forms: an octet string of an uncompressed key's length is "invalid" unless its prefix
 * is 04 (SEC 1 v2.0, 2.3.4, step 3.2), and one of any other length is invalid too. Hybrid form, an uncompressed key
 * whose prefix, 06 or 07, also holds the parity of y, comes from ANSI X9.62: `node:crypto` (OpenSSL) and WebKit's Web
 * Crypto accept it, where Chromium and Firefox refuse it, and WebKit skips the curve check the browser build makes of
 * an uncompressed key. So both builds refuse it, and any other octet string, whether or not the platform would take
 * it, with a message naming hybrid form for a hybrid key.
 *
 * @see {@link https://www.secg.org/sec1-v2.pdf}
 *
 * @param publicKey - public key, decoded
 * @param bytes - length of a coordinate on the curve
 * @returns whether the key is compressed or uncompressed
 * @throws {IsoCryptoInputError} for a key in neither form
 */
export const publicKeyForm = (
    publicKey: Uint8ArrayBuffer,
    bytes: number
): 'compressed' | 'uncompressed' => {
    const [prefix] = publicKey;
    if (
        publicKey.byteLength === bytes + 1 &&
        (prefix === EVEN_KEY_PREFIX || prefix === ODD_KEY_PREFIX)
    ) {
        return 'compressed';
    }
    if (publicKey.byteLength === 2 * bytes + 1) {
        if (prefix === UNCOMPRESSED_KEY_PREFIX) {
            return 'uncompressed';
        }
        if (prefix === HYBRID_EVEN_KEY_PREFIX || prefix === HYBRID_ODD_KEY_PREFIX) {
            throw invalidPublicKey(HYBRID_PUBLIC_KEY);
        }
    }
    throw invalidPublicKey('Public key is not a compressed or uncompressed key for the curve');
};

/**
 * Whether an uncompressed public key is a point on the curve.
 *
 * @param publicKey - public key of the uncompressed form
 * @param curve - curve the key is for
 * @returns true for a point on the curve
 */
export const isPublicKeyOnCurve = (publicKey: Uint8ArrayBuffer, curve: Curve): boolean => {
    const { bytes } = eccMeta(curve);
    const point = {
        x: BigInt(`0x${encode(publicKey.subarray(1, bytes + 1), 'hex')}`),
        y: BigInt(`0x${encode(publicKey.subarray(bytes + 1), 'hex')}`),
    };
    return isOnCurve(point, curves[curve]);
};

/**
 * Check a public key that the caller compresses or decompresses. An uncompressed key off the curve would compress to
 * the key of another point, as only the parity of y is kept.
 *
 * The coordinates of a compressed key aren't checked, which takes a square root: decompressing it does so.
 *
 * @param publicKey - public key, decoded
 * @param curve - curve the key is for
 * @returns `publicKey`, compressed, or uncompressed and on the curve
 * @throws {IsoCryptoInputError} for a curve other than p256, p384 or p521, a key that isn't a compressed or uncompressed
 * key for it, or an uncompressed key that isn't a point on it
 */
export const checkedPublicKey = (publicKey: Uint8ArrayBuffer, curve: Curve): Uint8ArrayBuffer => {
    checkCurve(curve);
    const form = publicKeyForm(publicKey, eccMeta(curve).bytes);
    if (form === 'uncompressed' && !isPublicKeyOnCurve(publicKey, curve)) {
        throw invalidPublicKey(NOT_ON_CURVE);
    }
    return publicKey;
};

/**
 * Error for a public key of either form that the platform refused, as it isn't a point on the curve, with the message
 * `decompressEccPublicKey` gives for such a key, so both builds give the same message.
 *
 * @param cause - the platform's error
 * @returns error to throw
 */
export const publicKeyError = (cause: unknown): IsoCryptoInputError =>
    platformError(IsoCryptoInputError, NOT_ON_CURVE, cause);

/**
 * Message for a private key outside the curve's range.
 *
 * @param curve - curve the key is for
 * @returns what is wrong with the key
 */
export const invalidPrivateKeyMessage = (curve: Curve): string =>
    `Private key is not valid for the ${curve} curve: it must be from 1 up to the curve's order`;

/**
 * Error for a private key outside the curve's range, found by iso-crypto, which `node:crypto` refuses too.
 *
 * @param curve - curve the key is for
 * @returns error to throw
 */
export const invalidPrivateKey = (curve: Curve): IsoCryptoInputError =>
    // `node:crypto`'s error, which iso-crypto 3 threw on Node.js (its browser build accepted the key)
    ownError(
        IsoCryptoInputError,
        invalidPrivateKeyMessage(curve),
        () => new RangeError('Private key is not valid for specified curve.')
    );
