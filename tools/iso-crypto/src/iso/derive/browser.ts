import type { HashAlgorithm } from '#internal/iso/lib/types.js';
import type * as Derive from './types.js';
import { decode } from '#encode';
import { checkParams } from '#internal/iso/lib/options.js';
import { readDeriveOptions } from './options.js';

const { crypto } = globalThis;

const hashAlgorithm = ({ algorithm, size }: HashAlgorithm): string =>
    algorithm === 'SHA1' ? 'SHA-1' : `SHA-${size}`;

export const deriveKey: (typeof Derive)['deriveKey'] = async (params, options = {}) => {
    const { secret, salt } = checkParams(params, "deriveKey's params");
    const derive = readDeriveOptions(options);
    const name = derive.algorithm;
    const hash = hashAlgorithm(derive.hash);

    const key = await crypto.subtle.importKey('raw', decode(secret), name, false, ['deriveBits']);

    const algorithm: HkdfParams | Pbkdf2Params =
        derive.algorithm === 'HKDF'
            ? { name, hash, salt: decode(salt), info: decode(derive.info) }
            : { name, hash, salt: decode(salt), iterations: derive.iterations };

    const bits = await crypto.subtle.deriveBits(algorithm, key, derive.size);
    return new Uint8Array(bits);
};
