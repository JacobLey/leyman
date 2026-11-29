import type { HashAlgorithm } from '#internal/iso/lib/types.js';
import type * as Derive from './types.js';
import { decode } from '#encode';
import { defaultHash } from '#internal/iso/lib/types.js';
import { keySize, pbkdf2Iterations } from './options.js';

const { crypto } = globalThis;

const hashAlgorithm = ({ algorithm, size }: HashAlgorithm): string =>
    algorithm === 'SHA1' ? 'SHA-1' : `SHA-${size}`;

export const deriveKey: (typeof Derive)['deriveKey'] = async ({ secret, salt }, options = {}) => {
    const hash = hashAlgorithm(options.hash ?? defaultHash);
    const name = options.algorithm ?? 'PBKDF2';
    const size = keySize(options.size);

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
