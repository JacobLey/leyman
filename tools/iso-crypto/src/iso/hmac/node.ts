import type { HashAlgorithm, InputText, Uint8ArrayBuffer } from '#internal/iso/lib/types.js';
import type * as Hmac from './types.js';
import { createHmac, timingSafeEqual } from 'node:crypto';
import { decode } from '#encode';
import { ownBytes } from '#internal/iso/lib/bytes-length.js';
import { checkOptions, checkParams, readHashAlgorithm } from '#internal/iso/lib/options.js';
import { decodeSignature } from '#internal/iso/lib/received-text.js';
import { decodeHmacSecret } from '#internal/iso/lib/secret.js';
import { defaultHash } from '#internal/iso/lib/types.js';

const hashAlgorithm = ({ algorithm, size }: HashAlgorithm): string =>
    algorithm === 'SHA1' ? 'sha1' : `sha${size}`;

const sign = (data: InputText, secret: InputText, hash: HashAlgorithm): Uint8ArrayBuffer =>
    createHmac(hashAlgorithm(readHashAlgorithm(hash)), decodeHmacSecret(secret))
        .update(decode(data))
        .digest();

export const hmac: (typeof Hmac)['hmac'] = async (params, options = {}) => {
    const { data, secret } = checkParams(params, "hmac's params");
    checkOptions(options, "hmac's options");
    const { hash = defaultHash } = options;
    return ownBytes(sign(data, secret, hash));
};

export const verifyHmac: (typeof Hmac)['verifyHmac'] = async (params, options = {}) => {
    const { data, secret, signature } = checkParams(params, "verifyHmac's params");
    checkOptions(options, "verifyHmac's options");
    const { hash = defaultHash } = options;
    const expected = sign(data, secret, hash);
    const actual = decodeSignature(signature);
    // `timingSafeEqual` throws for unequal lengths. The expected length is the hash's output size, so
    // checking it first reveals nothing.
    return actual.byteLength === expected.byteLength && timingSafeEqual(actual, expected);
};
