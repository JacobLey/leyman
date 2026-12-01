import type { Curve, Uint8ArrayBuffer } from '#internal/iso/lib/types.js';
import { IsoCryptoInputError, ownError, platformError } from '#internal/iso/lib/errors.js';
import { NOT_ON_CURVE } from '#internal/iso/lib/math.js';
import { eccMeta } from '#internal/iso/lib/size-meta.js';

const EVEN_KEY_PREFIX = 2;
const ODD_KEY_PREFIX = 3;

/**
 * Message for a public key no longer than a compressed key, but not one.
 */
const UNCOMPRESSED_KEY_PREFIX = 4;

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
