import type { Point } from '#internal/iso/lib/math.js';
import type { Curve, Uint8ArrayBuffer } from '#internal/iso/lib/types.js';
import type * as Ecdh from './types.js';
import { decode, encode } from '#encode';
import { compressEccPublicKey, decompressEccPublicKey } from '#internal/iso/ecc/compression.js';
import {
    invalidPrivateKey,
    isPublicKeyOnCurve,
    publicKeyError,
} from '#internal/iso/ecc/validation.js';
import { fixBytes, padBytes } from '#internal/iso/lib/bytes-length.js';
import { IsoCryptoInputError, ownError } from '#internal/iso/lib/errors.js';
import { curves, derivePublicKey, NOT_ON_CURVE } from '#internal/iso/lib/math.js';
import { eccMeta } from '#internal/iso/lib/size-meta.js';
import { subtleCrypto } from '#internal/iso/lib/subtle.js';

const BITS_PER_BYTE = 8;
const HEX_SIZE = 16;
const UNCOMPRESSED_KEY_PREFIX = 4;

/**
 * Web Crypto's parameters for ECDH keys on a curve.
 *
 * @param curve - curve the keys are on
 * @returns parameters to generate or import a key with
 */
export const curveToKeyParams = (curve: Curve): EcKeyGenParams => ({
    name: 'ECDH',
    namedCurve: curve.replace('p', 'P-'),
});

/**
 * Refuses an uncompressed public key that isn't a point on the curve, before Web Crypto imports it.
 *
 * SEC 1 (3.2.2.1) requires the check, as ECDH with a point off the curve can leak bits of the private key (an invalid
 * curve attack). The browser build checks it itself rather than rely on each engine's Web Crypto to.
 *
 * @see {@link https://www.secg.org/sec1-v2.pdf#page=26}
 *
 * @param publicKey - uncompressed public key, as `decompressEccPublicKey` returns it and Web Crypto imports it
 * @param curve - curve the key is for
 * @throws {IsoCryptoInputError} if the key is off the curve
 */
const checkPublicKey = (publicKey: Uint8ArrayBuffer, curve: Curve): void => {
    if (!isPublicKeyOnCurve(publicKey, curve)) {
        // The `DataError` iso-crypto 3 threw, as Chromium and Firefox do
        throw ownError(
            IsoCryptoInputError,
            NOT_ON_CURVE,
            message => new DOMException(message, 'DataError')
        );
    }
};

/**
 * Public key point of a private key.
 *
 * @param privateKey - private key, a big-endian integer
 * @param curve - curve the key is on
 * @returns public key point
 * @throws {IsoCryptoInputError} for a key outside `[1, n)`, which `node:crypto` refuses too. The ladder would return
 * the point of `key mod n` instead, or no point at all.
 */
const publicPoint = (privateKey: Uint8ArrayBuffer, curve: Curve): Point => {
    const key = BigInt(`0x${encode(privateKey, 'hex') || '0'}`);
    const curveSpec = curves[curve];
    if (key < 1n || key >= curveSpec.n) {
        throw invalidPrivateKey(curve);
    }
    return derivePublicKey(key, curveSpec);
};

const bigIntToBytes = (x: bigint, bytes: number): Uint8ArrayBuffer =>
    padBytes(decode({ text: x.toString(HEX_SIZE), encoding: 'hex' }), bytes);

/**
 * Import a public key into Web Crypto.
 *
 * @param publicKey - uncompressed public key
 * @param curve - curve the key is on
 * @returns key for ECDH
 * @rejects {IsoCryptoInputError} if Web Crypto refuses the key, which `checkPublicKey` already found on the curve
 */
const importPublicKey = async (publicKey: Uint8ArrayBuffer, curve: Curve): Promise<CryptoKey> => {
    const subtle = subtleCrypto();
    try {
        return await subtle.importKey('raw', publicKey, curveToKeyParams(curve), true, []);
    } catch (error) {
        throw publicKeyError(error);
    }
};

/**
 * Compute a shared secret with Web Crypto.
 *
 * @param privateKey - private key, as a JSON Web Key
 * @param publicKey - uncompressed public key, on the curve
 * @param curve - curve both keys are on
 * @returns shared secret
 */
const deriveSecret = async (
    privateKey: JsonWebKey,
    publicKey: Uint8ArrayBuffer,
    curve: Curve
): Promise<Uint8ArrayBuffer> => {
    const [privateEc, publicEc] = await Promise.all([
        subtleCrypto().importKey('jwk', privateKey, curveToKeyParams(curve), false, ['deriveKey']),
        importPublicKey(publicKey, curve),
    ]);

    const derivedSecret = await subtleCrypto().deriveKey(
        {
            name: 'ECDH',
            public: publicEc,
        },
        privateEc,
        {
            name: 'HMAC',
            hash: 'SHA-256',
            length: eccMeta(curve).bytes * BITS_PER_BYTE,
        },
        true,
        ['sign']
    );
    const secret = await subtleCrypto().exportKey('raw', derivedSecret);
    return new Uint8Array(secret);
};

export const ecdhParty: (typeof Ecdh)['ecdhParty'] = (privateKey, curve) => {
    const { bytes } = eccMeta(curve);
    const decoded = decode(privateKey);
    // Checked first, as fitting a key out of range could strip more than its leading zero bytes
    const point = publicPoint(decoded, curve);
    const x = bigIntToBytes(point.x, bytes);
    const y = bigIntToBytes(point.y, bytes);
    const jwk = {
        kty: 'EC',
        crv: curveToKeyParams(curve).namedCurve,
        // Browsers require `d` to be exactly the curve's length, where `node:crypto` accepts a key with
        // leading zero bytes stripped or added
        d: encode(fixBytes(decoded, bytes), 'base64url'),
        x: encode(x, 'base64url'),
        y: encode(y, 'base64url'),
    };
    return {
        getPublicKey: format => {
            const uncompressed = new Uint8Array([UNCOMPRESSED_KEY_PREFIX, ...x, ...y]);
            return format === 'uncompressed'
                ? uncompressed
                : compressEccPublicKey(uncompressed, curve);
        },
        computeSecret: async publicKey => {
            const uncompressed = decompressEccPublicKey(publicKey, curve);
            checkPublicKey(uncompressed, curve);
            return deriveSecret(jwk, uncompressed, curve);
        },
    };
};
