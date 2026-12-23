import type * as Ecdh from './types.js';
import { createECDH } from 'node:crypto';
import { decode } from '#encode';
import {
    invalidPrivateKeyMessage,
    publicKeyError,
    publicKeyForm,
} from '#internal/iso/ecc/validation.js';
import { ownBytes } from '#internal/iso/lib/bytes-length.js';
import { IsoCryptoInputError, platformError } from '#internal/iso/lib/errors.js';
import { eccMeta } from '#internal/iso/lib/size-meta.js';

/**
 * Name `node:crypto` (OpenSSL) has for each curve.
 */
export const curveNames = {
    p256: 'prime256v1',
    p384: 'secp384r1',
    p521: 'secp521r1',
} as const;

export const ecdhParty: (typeof Ecdh)['ecdhParty'] = (privateKey, curve) => {
    const ecdh = createECDH(curveNames[curve]);
    // Decoded first, as its errors are no key's
    const decoded = decode(privateKey);
    try {
        // Refuses a key outside the curve's range
        ecdh.setPrivateKey(decoded);
    } catch (error) {
        throw platformError(IsoCryptoInputError, invalidPrivateKeyMessage(curve), error);
    }
    return {
        getPublicKey: format => ownBytes(ecdh.getPublicKey(null, format)),
        computeSecret: async publicKey => {
            const decodedPublicKey = decode(publicKey);
            // `node:crypto` takes a key in hybrid form
            publicKeyForm(decodedPublicKey, eccMeta(curve).bytes);
            try {
                // Refuses a key that isn't a point on the curve
                return ecdh.computeSecret(decodedPublicKey);
            } catch (error) {
                throw publicKeyError(error);
            }
        },
    };
};
