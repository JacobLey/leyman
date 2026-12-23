import type { KeyObject } from 'node:crypto';
import type { InputText } from '#internal/iso/lib/types.js';
import type * as Ed25519 from './types.js';
// eslint-disable-next-line n/prefer-global/buffer -- Imported, as the package's source assumes no Node.js globals
import { Buffer } from 'node:buffer';
import { createPrivateKey, createPublicKey, sign, verify } from 'node:crypto';
import { decode, encode } from '#encode';
import { ownBytes } from '#internal/iso/lib/bytes-length.js';
import { checkParams } from '#internal/iso/lib/options.js';
import { randomBytes } from '#internal/iso/random/node.js';
import { KEY_BYTES, readKey, toPkcs8 } from './key.js';
import { isVerified } from './verify.js';

const importPrivateKey = (privateKey: InputText): KeyObject => {
    const pkcs8 = toPkcs8(readKey(privateKey, 'private'));
    return createPrivateKey({ key: Buffer.from(pkcs8), format: 'der', type: 'pkcs8' });
};

export const generateEd25519PrivateKey: (typeof Ed25519)['generateEd25519PrivateKey'] = async () =>
    randomBytes(KEY_BYTES);

export const generateEd25519PublicKey: (typeof Ed25519)['generateEd25519PublicKey'] =
    async privateKey => {
        const { x } = createPublicKey(importPrivateKey(privateKey)).export({ format: 'jwk' });
        return decode({ text: x!, encoding: 'base64url' });
    };

export const signEd25519: (typeof Ed25519)['signEd25519'] = async params => {
    const { data, privateKey } = checkParams(params, "signEd25519's params");
    // No digest, as Ed25519 has a hash of its own
    return ownBytes(sign(null, decode(data), importPrivateKey(privateKey)));
};

export const verifyEd25519: (typeof Ed25519)['verifyEd25519'] = async params =>
    isVerified(async ({ data, publicKey, signature }) => {
        const key = createPublicKey({
            key: { kty: 'OKP', crv: 'Ed25519', x: encode(publicKey, 'base64url') },
            format: 'jwk',
        });
        return verify(null, data, key, signature);
    }, params);
