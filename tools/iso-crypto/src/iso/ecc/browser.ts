import type * as Ecc from './types.js';
import { decode, decodeCopy } from '#encode';
import { decrypt, encrypt } from '#encrypt';
import { curveToKeyParams, ecdhParty } from '#internal/iso/ecdh/browser.js';
import { decodeAdditionalData } from '#internal/iso/lib/additional-data.js';
import { padBytes } from '#internal/iso/lib/bytes-length.js';
import {
    checkCurve,
    checkOptions,
    checkParams,
    readEncryption,
} from '#internal/iso/lib/options.js';
import { decodeMessage } from '#internal/iso/lib/received-text.js';
import { eccMeta } from '#internal/iso/lib/size-meta.js';
import { subtleCrypto } from '#internal/iso/lib/subtle.js';
import { Algorithms, defaultCurve, defaultEncryption } from '#internal/iso/lib/types.js';
import { eccKey, isSecretKey } from './key.js';

export const generateEccPrivateKey: (typeof Ecc)['generateEccPrivateKey'] = async (
    curve = defaultCurve
) => {
    checkCurve(curve);
    const ecdh = await subtleCrypto().generateKey(curveToKeyParams(curve), true, ['deriveKey']);
    const key = await subtleCrypto().exportKey('jwk', ecdh.privateKey);
    return padBytes(decode({ text: key.d!, encoding: 'base64url' }), eccMeta(curve).bytes);
};
export const generateEccPublicKey: (typeof Ecc)['generateEccPublicKey'] = (
    privateKey,
    curve = defaultCurve
) => {
    checkCurve(curve);
    return ecdhParty(privateKey, curve).getPublicKey('compressed');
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
    const party = ecdhParty(privateKey, curve);
    const secret = await party.computeSecret(publicKey);
    const encrypted = await encrypt(
        {
            data: decodedData,
            secret: await eccKey(secret, curve, encryption),
        },
        {
            encryption,
            additionalData: aad,
            hash: Algorithms.RAW,
            unsafeFitKey: isSecretKey(encryption),
        }
    );

    return {
        ...encrypted,
        publicKey: party.getPublicKey('compressed'),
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
    // Before the message, so a mistake of the caller's is never taken for a bad message
    const party = ecdhParty(privateKey, curve);
    const content = decodeMessage(encrypted);
    const decodedIv = decodeMessage(iv);
    const secret = await party.computeSecret(publicKey);
    return decrypt(
        {
            encrypted: content,
            iv: decodedIv,
            secret: await eccKey(secret, curve, encryption),
        },
        {
            encryption,
            additionalData: aad,
            hash: Algorithms.RAW,
            unsafeFitKey: isSecretKey(encryption),
        }
    );
};
