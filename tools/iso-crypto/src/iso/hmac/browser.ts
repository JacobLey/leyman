import type { HashAlgorithm, Uint8ArrayBuffer } from '#internal/iso/lib/types.js';
import type * as Hmac from './types.js';
import { decodeCopy } from '#encode';
import { checkOptions, checkParams, readHashAlgorithm } from '#internal/iso/lib/options.js';
import { decodeSignature } from '#internal/iso/lib/received-text.js';
import { decodeHmacSecret } from '#internal/iso/lib/secret.js';
import { subtleCrypto } from '#internal/iso/lib/subtle.js';
import { defaultHash } from '#internal/iso/lib/types.js';

const hashAlgorithm = ({ algorithm, size }: HashAlgorithm): string =>
    algorithm === 'SHA1' ? 'SHA-1' : `SHA-${size}`;

const importKey = async (
    secret: Uint8ArrayBuffer,
    hash: HashAlgorithm,
    usage: KeyUsage
): Promise<CryptoKey> =>
    subtleCrypto().importKey('raw', secret, { name: 'HMAC', hash: hashAlgorithm(hash) }, false, [
        usage,
    ]);

export const hmac: (typeof Hmac)['hmac'] = async (params, options = {}) => {
    const { data, secret } = checkParams(params, "hmac's params");
    checkOptions(options, "hmac's options");
    const { hash = defaultHash } = options;
    const algorithm = readHashAlgorithm(hash);
    const decodedSecret = decodeHmacSecret(secret);
    const decodedData = decodeCopy(data);
    const key = await importKey(decodedSecret, algorithm, 'sign');
    const signature = await subtleCrypto().sign('HMAC', key, decodedData);
    return new Uint8Array(signature);
};

// `verify` compares in constant time, and resolves `false` for a signature of the wrong length.
// https://w3c.github.io/webcrypto/#hmac-operations-verify
export const verifyHmac: (typeof Hmac)['verifyHmac'] = async (params, options = {}) => {
    const { data, secret, signature } = checkParams(params, "verifyHmac's params");
    checkOptions(options, "verifyHmac's options");
    const { hash = defaultHash } = options;
    const algorithm = readHashAlgorithm(hash);
    const decodedSecret = decodeHmacSecret(secret);
    const decodedData = decodeCopy(data);
    const decodedSignature = decodeSignature(signature);
    const key = await importKey(decodedSecret, algorithm, 'verify');
    return subtleCrypto().verify('HMAC', key, decodedSignature, decodedData);
};
