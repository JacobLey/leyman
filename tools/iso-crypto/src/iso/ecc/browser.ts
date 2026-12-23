import type { Point } from '#internal/iso/lib/math.js';
import type { Curve, InputText, Uint8ArrayBuffer } from '#internal/iso/lib/types.js';
import type * as Ecc from './types.js';
import { decode, decodeCopy, encode } from '#encode';
import { decrypt, encrypt } from '#encrypt';
import { decodeAdditionalData } from '#internal/iso/lib/additional-data.js';
import { fixBytes, padBytes } from '#internal/iso/lib/bytes-length.js';
import { IsoCryptoInputError, ownError } from '#internal/iso/lib/errors.js';
import { curves, derivePublicKey, isOnCurve, NOT_ON_CURVE } from '#internal/iso/lib/math.js';
import {
    checkCurve,
    checkOptions,
    checkParams,
    readEncryption,
} from '#internal/iso/lib/options.js';
import { eccMeta } from '#internal/iso/lib/size-meta.js';
import { subtleCrypto } from '#internal/iso/lib/subtle.js';
import { Algorithms, defaultCurve, defaultEncryption } from '#internal/iso/lib/types.js';
import { decompressEccPublicKey } from './compression.js';
import { eccKey } from './key.js';
import { invalidPrivateKey, publicKeyError } from './validation.js';

const BITS_PER_BYTE = 8;
const HEX_SIZE = 16;

const curveToKeyParams = (curve: Curve): EcKeyGenParams => ({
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
    const { bytes } = eccMeta(curve);
    const point = {
        x: BigInt(`0x${encode(publicKey.subarray(1, bytes + 1), 'hex')}`),
        y: BigInt(`0x${encode(publicKey.subarray(bytes + 1), 'hex')}`),
    };
    if (!isOnCurve(point, curves[curve])) {
        // The `DataError` iso-crypto 3 threw, as Chromium and Firefox do
        throw ownError(
            IsoCryptoInputError,
            NOT_ON_CURVE,
            message => new DOMException(message, 'DataError')
        );
    }
};

export const generateEccPrivateKey: (typeof Ecc)['generateEccPrivateKey'] = async (
    curve = defaultCurve
) => {
    checkCurve(curve);
    const ecdh = await subtleCrypto().generateKey(curveToKeyParams(curve), true, ['deriveKey']);
    const key = await subtleCrypto().exportKey('jwk', ecdh.privateKey);
    return padBytes(decode({ text: key.d!, encoding: 'base64url' }), eccMeta(curve).bytes);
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
const getPublicKey = (privateKey: InputText, curve: Curve): Point => {
    const key = BigInt(`0x${encode(decode(privateKey), 'hex') || '0'}`);
    const curveSpec = curves[curve];
    if (key < 1n || key >= curveSpec.n) {
        throw invalidPrivateKey(curve);
    }
    return derivePublicKey(key, curveSpec);
};
const bigIntToBase64Url = (x: bigint, bytes: number): string => {
    const decoded = decode({ text: x.toString(HEX_SIZE), encoding: 'hex' });
    return encode(padBytes(decoded, bytes), 'base64url');
};
const derivePublicKeyBase64 = (privateKey: InputText, curve: Curve): { x: string; y: string } => {
    const { x, y } = getPublicKey(privateKey, curve);
    const { bytes } = eccMeta(curve);
    return {
        x: bigIntToBase64Url(x, bytes),
        y: bigIntToBase64Url(y, bytes),
    };
};

export const generateEccPublicKey: (typeof Ecc)['generateEccPublicKey'] = (
    privateKey,
    curve = defaultCurve
) => {
    checkCurve(curve);
    const { x, y } = getPublicKey(privateKey, curve);
    const { bytes } = eccMeta(curve);
    const decodedX = decode({ text: x.toString(HEX_SIZE), encoding: 'hex' });

    return new Uint8Array([2 + Number(y & 1n), ...padBytes(decodedX, bytes)]);
};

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

const eccSecret = async ({
    curve,
    privateKey,
    publicKey,
}: {
    curve: Curve;
    publicKey: InputText;
    privateKey: InputText;
}): Promise<{
    secret: Uint8ArrayBuffer;
    privateEc: CryptoKey;
}> => {
    const bufferPrivateKey = decode(privateKey);
    const curveParams = curveToKeyParams(curve);
    const { bytes } = eccMeta(curve);
    // Checked first, as fitting a key out of range could strip more than its leading zero bytes
    const publicPoint = derivePublicKeyBase64(bufferPrivateKey, curve);
    // Browsers require `d` to be exactly the curve's length, where `node:crypto` accepts a key with
    // leading zero bytes stripped or added
    const d = encode(fixBytes(bufferPrivateKey, bytes), 'base64url');
    const bufferPublicKey = decompressEccPublicKey(publicKey, curve);
    checkPublicKey(bufferPublicKey, curve);

    const [privateEc, publicEc] = await Promise.all([
        subtleCrypto().importKey(
            'jwk',
            {
                crv: curveParams.namedCurve,
                kty: 'EC',
                d,
                ...publicPoint,
            },
            curveParams,
            true,
            ['deriveKey']
        ),
        importPublicKey(bufferPublicKey, curve),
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
            length: bytes * BITS_PER_BYTE,
        },
        true,
        ['sign']
    );
    const secret = await subtleCrypto().exportKey('raw', derivedSecret);

    return {
        secret: new Uint8Array(secret),
        privateEc,
    };
};

export const eccEncrypt: (typeof Ecc)['eccEncrypt'] = async (params, options = {}) => {
    const { data, publicKey, privateKey } = checkParams(params, "eccEncrypt's params");
    checkOptions(options, "eccEncrypt's options");
    const {
        curve = defaultCurve,
        encryption: encryptionOption = defaultEncryption,
        additionalData,
    } = options;
    checkCurve(curve);
    const encryption = readEncryption(encryptionOption);
    const aad = decodeAdditionalData(encryption, additionalData);
    const decodedData = decodeCopy(data);
    const secretKey = await eccSecret({ curve, privateKey, publicKey });

    const secret = await eccKey(secretKey.secret, curve, encryption);
    const [encrypted, jwk] = await Promise.all([
        encrypt(
            { data: decodedData, secret },
            { encryption, additionalData: aad, hash: Algorithms.RAW }
        ),
        subtleCrypto().exportKey('jwk', secretKey.privateEc),
    ]);

    const odd = decode({ text: jwk.y!, encoding: 'base64url' }).at(-1)! & 1;

    const publicX = decode({ text: jwk.x!, encoding: 'base64url' });
    const { bytes } = eccMeta(curve);

    return {
        ...encrypted,
        publicKey: new Uint8Array([2 + odd, ...padBytes(publicX, bytes)]),
    };
};
export const eccDecrypt: (typeof Ecc)['eccDecrypt'] = async (params, options = {}) => {
    const { encrypted, iv, publicKey, privateKey } = checkParams(params, "eccDecrypt's params");
    checkOptions(options, "eccDecrypt's options");
    const {
        curve = defaultCurve,
        encryption: encryptionOption = defaultEncryption,
        additionalData,
    } = options;
    checkCurve(curve);
    const encryption = readEncryption(encryptionOption);
    const aad = decodeAdditionalData(encryption, additionalData);
    const content = decodeCopy(encrypted);
    const decodedIv = decodeCopy(iv);
    const { secret } = await eccSecret({ curve, privateKey, publicKey });

    return decrypt(
        {
            encrypted: content,
            iv: decodedIv,
            secret: await eccKey(secret, curve, encryption),
        },
        { encryption, additionalData: aad, hash: Algorithms.RAW }
    );
};
