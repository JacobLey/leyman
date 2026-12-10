import type { HashAlgorithm } from '#internal/iso/lib/types.js';
import type * as Derive from './types.js';
import { hkdf, pbkdf2 } from 'node:crypto';
import { promisify } from 'node:util';
import { decode } from '#encode';
import {
    checkDeriveAlgorithm,
    checkHashAlgorithm,
    checkOptions,
    checkParams,
} from '#internal/iso/lib/options.js';
import { defaultHash } from '#internal/iso/lib/types.js';
import { BITS_PER_BYTE } from './defaults.js';
import { hkdfKeySize, keySize, pbkdf2Iterations } from './options.js';

const hkdfAsync = promisify(hkdf);
const pbkdf2Async = promisify(pbkdf2);

const hashAlgorithm = ({ algorithm, size }: HashAlgorithm): string =>
    algorithm === 'SHA1' ? 'sha1' : `sha${size}`;

export const deriveKey: (typeof Derive)['deriveKey'] = async (params, options = {}) => {
    const { secret, salt } = checkParams(params, "deriveKey's params");
    checkOptions(options, "deriveKey's options");
    checkDeriveAlgorithm(options.algorithm);
    const hashOption = options.hash ?? defaultHash;
    checkHashAlgorithm(hashOption);
    const digest = hashAlgorithm(hashOption);

    if (options.algorithm === 'HKDF') {
        const bytes = hkdfKeySize(options.size, hashOption) / BITS_PER_BYTE;
        const key = await hkdfAsync(
            digest,
            decode(secret),
            decode(salt),
            decode(options.info ?? ''),
            bytes
        );
        return new Uint8Array(key);
    }

    const bytes = keySize(options.size) / BITS_PER_BYTE;
    const key = await pbkdf2Async(
        decode(secret),
        decode(salt),
        pbkdf2Iterations(options.iterations),
        bytes,
        digest
    );
    return new Uint8Array(key);
};
