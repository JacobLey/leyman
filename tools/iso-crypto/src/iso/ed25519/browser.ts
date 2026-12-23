import type { Uint8ArrayBuffer } from '#internal/iso/lib/types.js';
import type * as Ed25519 from './types.js';
import { decode, decodeCopy } from '#encode';
import { IsoCryptoInputError, platformError } from '#internal/iso/lib/errors.js';
import { checkParams } from '#internal/iso/lib/options.js';
import { subtleCrypto } from '#internal/iso/lib/subtle.js';
import { randomBytes } from '#internal/iso/random/browser.js';
import { KEY_BYTES, readKey, toPkcs8 } from './key.js';
import { isVerified } from './verify.js';

const ALGORITHM = 'Ed25519';

/**
 * Import a key into Web Crypto.
 *
 * @param format - how the key is encoded
 * @param key - encoded key, whose length was already checked, which is all of it that Web Crypto checks
 * @param usage - what the key is for
 * @returns extractable key for Web Crypto, as a public key is read back from its private key
 * @rejects {IsoCryptoInputError} where the platform doesn't have Ed25519
 */
const importKey = async (
    format: 'pkcs8' | 'raw',
    key: Uint8ArrayBuffer,
    usage: 'sign' | 'verify'
): Promise<CryptoKey> => {
    const subtle = subtleCrypto();
    try {
        return await subtle.importKey(format, key, ALGORITHM, true, [usage]);
    } catch (error) {
        throw platformError(
            IsoCryptoInputError,
            "Ed25519 is not supported by this platform's Web Crypto",
            error
        );
    }
};

export const generateEd25519PrivateKey: (typeof Ed25519)['generateEd25519PrivateKey'] = async () =>
    randomBytes(KEY_BYTES);

export const generateEd25519PublicKey: (typeof Ed25519)['generateEd25519PublicKey'] =
    async privateKey => {
        const key = await importKey('pkcs8', toPkcs8(readKey(privateKey, 'private')), 'sign');
        const { x } = await subtleCrypto().exportKey('jwk', key);
        return decode({ text: x!, encoding: 'base64url' });
    };

export const signEd25519: (typeof Ed25519)['signEd25519'] = async params => {
    const { data, privateKey } = checkParams(params, "signEd25519's params");
    const decodedData = decodeCopy(data);
    const key = await importKey('pkcs8', toPkcs8(readKey(privateKey, 'private')), 'sign');
    const signature = await subtleCrypto().sign(ALGORITHM, key, decodedData);
    return new Uint8Array(signature);
};

export const verifyEd25519: (typeof Ed25519)['verifyEd25519'] = async params =>
    isVerified(async ({ data, publicKey, signature }) => {
        const key = await importKey('raw', publicKey, 'verify');
        return subtleCrypto().verify(ALGORITHM, key, signature, data);
    }, params);
