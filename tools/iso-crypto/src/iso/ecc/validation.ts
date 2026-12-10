import type { Curve, Uint8ArrayBuffer } from '#internal/iso/lib/types.js';
import { IsoCryptoInputError, ownError, platformError } from '#internal/iso/lib/errors.js';
import { NOT_ON_CURVE } from '#internal/iso/lib/math.js';
import { eccMeta } from '#internal/iso/lib/size-meta.js';

const EVEN_KEY_PREFIX = 2;
const ODD_KEY_PREFIX = 3;

const UNCOMPRESSED_KEY_PREFIX = 4;
const HYBRID_EVEN_KEY_PREFIX = 6;
const HYBRID_ODD_KEY_PREFIX = 7;

/**
 * Message for a public key that isn't a compressed or uncompressed key.
 */
export const NOT_A_PUBLIC_KEY = 'Public key is not a compressed or uncompressed key for the curve';

/**
 * Whether a public key has the form of a compressed key: an even or odd prefix, and the x coordinate.
 *
 * @param publicKey - key to check
 * @param bytes - length of a coordinate on the curve
 * @returns true for a compressed key, which may still not be a point on the curve
 */
export const isCompressedForm = (publicKey: Uint8ArrayBuffer, bytes: number): boolean =>
    publicKey.byteLength === bytes + 1 &&
    (publicKey[0] === EVEN_KEY_PREFIX || publicKey[0] === ODD_KEY_PREFIX);

/**
 * Whether a public key has the form of an uncompressed key: the uncompressed prefix, then both coordinates.
 *
 * @param publicKey - key to check
 * @param bytes - length of a coordinate on the curve
 * @returns true for an uncompressed key, which may still not be a point on the curve
 */
export const isUncompressedForm = (publicKey: Uint8ArrayBuffer, bytes: number): boolean =>
    publicKey.byteLength === 2 * bytes + 1 && publicKey[0] === UNCOMPRESSED_KEY_PREFIX;

/**
 * Message for a public key in hybrid form.
 */
const HYBRID_PUBLIC_KEY =
    'Public key is in hybrid form (prefix 06 or 07), which iso-crypto does not support: give it compressed or ' +
    'uncompressed';

/**
 * Refuse a public key in hybrid form: an uncompressed key whose prefix, 06 or 07, also holds the parity of y.
 *
 * SEC 1 converts only compressed and uncompressed keys: an octet string of an uncompressed key's length is "invalid"
 * unless its prefix is 04 (SEC 1 v2.0, 2.3.4, step 3.2). Hybrid form comes from ANSI X9.62, and `node:crypto` (OpenSSL)
 * and WebKit's Web Crypto accept it, where Chromium and Firefox refuse it, and WebKit skips the curve check the browser
 * build makes of an uncompressed key. So both builds refuse it first, whether or not it is a point on the curve.
 *
 * @see {@link https://www.secg.org/sec1-v2.pdf}
 *
 * @param publicKey - public key, decoded
 * @param bytes - length of a coordinate on the curve
 * @throws {IsoCryptoInputError} for a key in hybrid form
 */
export const checkNotHybrid = (publicKey: Uint8ArrayBuffer, bytes: number): void => {
    if (
        publicKey.byteLength === 2 * bytes + 1 &&
        (publicKey[0] === HYBRID_EVEN_KEY_PREFIX || publicKey[0] === HYBRID_ODD_KEY_PREFIX)
    ) {
        // Node.js took it in iso-crypto 3, and browsers refused it with errors of their own, so the legacy error is a
        // plain `Error`, as `notAPublicKey`'s is
        throw ownError(IsoCryptoInputError, HYBRID_PUBLIC_KEY, message => new Error(message));
    }
};

/**
 * Error for a public key that isn't a compressed key, but no longer than one.
 *
 * @returns error to throw
 */
export const notAPublicKey = (): IsoCryptoInputError =>
    ownError(IsoCryptoInputError, NOT_A_PUBLIC_KEY, message => new Error(message));

/**
 * Error for a public key the platform refused, with the message `decompressEccPublicKey` gives for the same key, so
 * both builds give the same message.
 *
 * @param publicKey - public key the platform refused
 * @param curve - curve the key is for
 * @param cause - the platform's error
 * @returns error to throw
 */
export const publicKeyError = (
    publicKey: Uint8ArrayBuffer,
    curve: Curve,
    cause: unknown
): IsoCryptoInputError => {
    const { bytes } = eccMeta(curve);
    const isMalformed =
        !isCompressedForm(publicKey, bytes) && !isUncompressedForm(publicKey, bytes);
    return platformError(IsoCryptoInputError, isMalformed ? NOT_A_PUBLIC_KEY : NOT_ON_CURVE, cause);
};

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
