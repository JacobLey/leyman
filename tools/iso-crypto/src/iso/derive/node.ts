import type { HashAlgorithm } from '#internal/iso/lib/types.js';
import type * as Derive from './types.js';
import { hkdf, pbkdf2 } from 'node:crypto';
import { promisify } from 'node:util';
import { decode } from '#encode';
import { checkParams } from '#internal/iso/lib/options.js';
import { BITS_PER_BYTE } from './defaults.js';
import { readDeriveOptions } from './options.js';

const hkdfAsync = promisify(hkdf);
const pbkdf2Async = promisify(pbkdf2);

const hashAlgorithm = ({ algorithm, size }: HashAlgorithm): string =>
    algorithm === 'SHA1' ? 'sha1' : `sha${size}`;

export const deriveKey: (typeof Derive)['deriveKey'] = async (params, options = {}) => {
    const { secret, salt } = checkParams(params, "deriveKey's params");
    const derive = readDeriveOptions(options);
    const digest = hashAlgorithm(derive.hash);
    const bytes = derive.size / BITS_PER_BYTE;

    if (derive.algorithm === 'HKDF') {
        const key = await hkdfAsync(
            digest,
            decode(secret),
            decode(salt),
            decode(derive.info),
            bytes
        );
        return new Uint8Array(key);
    }

    const key = await pbkdf2Async(decode(secret), decode(salt), derive.iterations, bytes, digest);
    return new Uint8Array(key);
};
