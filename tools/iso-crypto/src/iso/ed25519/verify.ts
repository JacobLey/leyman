import type { Uint8ArrayBuffer } from '#internal/iso/lib/types.js';
import type * as Ed25519 from './types.js';
import { decodeCopy, encode } from '#encode';
import { checkParams } from '#internal/iso/lib/options.js';
import { decodeSignature } from '#internal/iso/lib/received-text.js';
import { KEY_BYTES, readKey } from './key.js';

/**
 * Size of a signature: a point, `R`, and a number, `S`.
 */
const SIGNATURE_BYTES = 64;

/* eslint-disable @typescript-eslint/no-magic-numbers -- The curve's constants */
/**
 * The field's prime.
 *
 * @see {@link https://www.rfc-editor.org/rfc/rfc8032#section-5.1}
 */
const P = 2n ** 255n - 19n;
/**
 * The bits of an encoded point that hold y. The one above them is the sign of x.
 */
const Y_MASK = 2n ** 255n - 1n;
/* eslint-enable @typescript-eslint/no-magic-numbers */
/**
 * The y of two of the four points of order 8. The other two have its negative.
 *
 * Doubled, they give a point with y = 0, so `d * y^4 + 2 * y^2 = 1 (mod p)`, with the curve's `d`.
 */
const ORDER_8_Y = 0x5fc536d_880238b1_3933c6d3_05acdfd5_f098eff2_89f4c345_b027b2c2_8f95e826n;
/**
 * The y of every point of small order: 1 (order 1), -1 (order 2), 0 (order 4) and the two of order 8. Those points are
 * the only ones with these y, whatever the sign of x.
 */
const smallOrderYs: ReadonlySet<bigint> = new Set([0n, 1n, P - 1n, ORDER_8_Y, P - ORDER_8_Y]);

/**
 * Whether a point can be one a signer uses: its y is below the prime, as RFC 8032 requires, and isn't that of a point of
 * small order. It may still not be on the curve, which every platform checks.
 *
 * With a key or R of small order, a signature can verify for data nobody signed, or for more than one key. Web Crypto's
 * specification refuses both, but not every engine does.
 *
 * @see {@link https://w3c.github.io/webcrypto/#ed25519-operations-verify}
 *
 * @see {@link https://www.rfc-editor.org/rfc/rfc8032#section-5.1.3}
 *
 * @param point - encoded point, 32 bytes: y, little-endian, with the sign of x as the last byte's highest bit
 * @returns false for a point to refuse
 */
export const isUsablePoint = (point: Uint8ArrayBuffer): boolean => {
    const y = BigInt(`0x${encode(point.toReversed(), 'hex')}`) & Y_MASK;
    return y < P && !smallOrderYs.has(y);
};

/**
 * Inputs of a verification, of the right lengths, and with nothing in them that platforms disagree on.
 */
interface Verification {
    readonly data: Uint8ArrayBuffer;
    readonly publicKey: Uint8ArrayBuffer;
    readonly signature: Uint8ArrayBuffer;
}

/**
 * `verifyEd25519`, on a platform's own verification, which only sees what passes the checks both builds share.
 *
 * @param isVerifiedByPlatform - the platform's verification
 * @param params - parameters of `verifyEd25519`
 * @returns whether the signature is the key's, of the data
 */
export const isVerified = async (
    isVerifiedByPlatform: (verification: Verification) => Promise<boolean>,
    params: Parameters<(typeof Ed25519)['verifyEd25519']>[0]
): Promise<boolean> => {
    const { data, publicKey, signature } = checkParams(params, "verifyEd25519's params");
    const verification = {
        data: decodeCopy(data),
        publicKey: readKey(publicKey, 'public'),
        signature: decodeSignature(signature),
    };
    return (
        verification.signature.byteLength === SIGNATURE_BYTES &&
        isUsablePoint(verification.publicKey) &&
        isUsablePoint(verification.signature.subarray(0, KEY_BYTES)) &&
        isVerifiedByPlatform(verification)
    );
};
