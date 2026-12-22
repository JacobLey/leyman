import type { ECDH } from 'node:crypto';
import type { Curve, InputText, Uint8ArrayBuffer } from '#internal/iso/lib/types.js';
import type * as Ecc from './types.js';
import { createECDH } from 'node:crypto';
import { decode, decodeCopy } from '#encode';
import { decrypt, encrypt } from '#encrypt';
import { decodeAdditionalData } from '#internal/iso/lib/additional-data.js';
import { padBytes } from '#internal/iso/lib/bytes-length.js';
import { IsoCryptoInputError, platformError } from '#internal/iso/lib/errors.js';
import {
    checkCurve,
    checkOptions,
    checkParams,
    readEncryption,
} from '#internal/iso/lib/options.js';
import { eccMeta } from '#internal/iso/lib/size-meta.js';
import { Algorithms, defaultCurve, defaultEncryption } from '#internal/iso/lib/types.js';
import { eccKey } from './key.js';
import { invalidPrivateKeyMessage, publicKeyError, publicKeyForm } from './validation.js';

const getECDH = (curve: Curve): ECDH =>
    createECDH(curve === 'p256' ? 'prime256v1' : `sec${curve}r1`);

/**
 * ECDH with a private key set.
 *
 * @param privateKey - key to set
 * @param curve - curve the key is on
 * @returns ECDH holding the key
 * @throws {IsoCryptoInputError} for a key outside the curve's range, which `node:crypto` refuses
 */
const withPrivateKey = (privateKey: InputText, curve: Curve): ECDH => {
    const ecdh = getECDH(curve);
    // Decoded first, as its errors are no key's
    const decoded = decode(privateKey);
    try {
        ecdh.setPrivateKey(decoded);
    } catch (error) {
        throw platformError(IsoCryptoInputError, invalidPrivateKeyMessage(curve), error);
    }
    return ecdh;
};

/**
 * Shared secret of a private key and a public key.
 *
 * @param ecdh - ECDH with the private key set
 * @param publicKey - the other party's public key
 * @param curve - curve the keys are on
 * @returns secret both parties compute
 * @throws {IsoCryptoInputError} for a public key that isn't a compressed or uncompressed key for the curve, which
 * `node:crypto` refuses unless it is in hybrid form, or isn't a point on the curve, which `node:crypto` refuses
 */
const computeSecret = (ecdh: ECDH, publicKey: InputText, curve: Curve): Uint8ArrayBuffer => {
    const decoded = decode(publicKey);
    publicKeyForm(decoded, eccMeta(curve).bytes);
    try {
        return ecdh.computeSecret(decoded);
    } catch (error) {
        throw publicKeyError(error);
    }
};

export const generateEccPrivateKey: (typeof Ecc)['generateEccPrivateKey'] = async (
    curve = defaultCurve
): Promise<Uint8ArrayBuffer> => {
    checkCurve(curve);
    const ecdh = getECDH(curve);
    const { bytes } = eccMeta(curve);
    ecdh.generateKeys();
    return padBytes(ecdh.getPrivateKey(), bytes);
};
export const generateEccPublicKey: (typeof Ecc)['generateEccPublicKey'] = (
    privateKey,
    curve = defaultCurve
) => {
    checkCurve(curve);
    return withPrivateKey(privateKey, curve).getPublicKey(null, 'compressed');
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
    const ecdh = withPrivateKey(privateKey, curve);
    const sharedSecret = computeSecret(ecdh, publicKey, curve);
    const encrypted = await encrypt(
        {
            data: decodedData,
            secret: await eccKey(sharedSecret, curve, encryption),
        },
        { encryption, additionalData: aad, hash: Algorithms.RAW }
    );

    return {
        ...encrypted,
        publicKey: ecdh.getPublicKey(null, 'compressed'),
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
    const ecdh = withPrivateKey(privateKey, curve);
    const sharedSecret = computeSecret(ecdh, publicKey, curve);
    return decrypt(
        {
            encrypted: content,
            iv: decodedIv,
            secret: await eccKey(sharedSecret, curve, encryption),
        },
        { encryption, additionalData: aad, hash: Algorithms.RAW }
    );
};
