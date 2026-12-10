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
import { hkdfInfo, hkdfKeySize, keySize, pbkdf2Iterations } from './options.js';

const { crypto } = globalThis;

const hashAlgorithm = ({ algorithm, size }: HashAlgorithm): string =>
    algorithm === 'SHA1' ? 'SHA-1' : `SHA-${size}`;

export const deriveKey: (typeof Derive)['deriveKey'] = async (params, options = {}) => {
    const { secret, salt } = checkParams(params, "deriveKey's params");
    checkOptions(options, "deriveKey's options");
    checkDeriveAlgorithm(options.algorithm);
    // A default for `undefined` alone, so `null` is refused like any other value outside the option's type
    const { hash: hashOption = defaultHash } = options;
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
            ? {
                  name,
                  hash,
                  salt: decode(salt),
                  info: decode(hkdfInfo(options)),
              }
            : {
                  name,
                  hash,
                  salt: decode(salt),
                  iterations: pbkdf2Iterations(options.iterations),
              };

    const bits = await crypto.subtle.deriveBits(algorithm, key, size);
    return new Uint8Array(bits);
};
