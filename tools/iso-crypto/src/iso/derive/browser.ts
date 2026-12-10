import type { HashAlgorithm } from '#internal/iso/lib/types.js';
import type * as Derive from './types.js';
import { decode } from '#encode';
import {
    checkDeriveAlgorithm,
    checkHashAlgorithm,
    checkOptions,
    checkParams,
} from '#internal/iso/lib/options.js';
import { defaultHash } from '#internal/iso/lib/types.js';
import { hkdfKeySize, keySize, pbkdf2Iterations } from './options.js';

const { crypto } = globalThis;

const hashAlgorithm = ({ algorithm, size }: HashAlgorithm): string =>
    algorithm === 'SHA1' ? 'SHA-1' : `SHA-${size}`;

export const deriveKey: (typeof Derive)['deriveKey'] = async (params, options = {}) => {
    const { secret, salt } = checkParams(params, "deriveKey's params");
    checkOptions(options, "deriveKey's options");
    checkDeriveAlgorithm(options.algorithm);
    const hashOption = options.hash ?? defaultHash;
    checkHashAlgorithm(hashOption);
    const hash = hashAlgorithm(hashOption);
    const name = options.algorithm ?? 'PBKDF2';
    const size =
        options.algorithm === 'HKDF'
            ? hkdfKeySize(options.size, hashOption)
            : keySize(options.size);

    const key = await crypto.subtle.importKey('raw', decode(secret), name, false, ['deriveBits']);

    const algorithm: HkdfParams | Pbkdf2Params =
        options.algorithm === 'HKDF'
            ? { name, hash, salt: decode(salt), info: decode(options.info ?? '') }
            : {
                  name,
                  hash,
                  salt: decode(salt),
                  iterations: pbkdf2Iterations(options.iterations),
              };

    const bits = await crypto.subtle.deriveBits(algorithm, key, size);
    return new Uint8Array(bits);
};
