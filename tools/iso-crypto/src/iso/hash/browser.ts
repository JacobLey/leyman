import type { HashAlgorithm, Uint8ArrayBuffer } from '#internal/iso/lib/types.js';
import type * as HashMethods from './types.js';
import { decode } from '#encode';
import { checkHash } from '#internal/iso/lib/options.js';
import { Algorithms, defaultHash } from '#internal/iso/lib/types.js';

const { crypto } = globalThis;

const hashAlgorithm = ({ algorithm, size }: HashAlgorithm): string =>
    algorithm === 'SHA1' ? 'SHA-1' : `SHA-${size}`;

export const hash: (typeof HashMethods)['hash'] = async (
    input,
    algorithm = defaultHash
): Promise<Uint8ArrayBuffer> => {
    checkHash(algorithm);
    const decoded = decode(input);

    if (algorithm === Algorithms.RAW) {
        return decoded;
    }

    const buffer = await crypto.subtle.digest(hashAlgorithm(algorithm), decoded);
    return new Uint8Array(buffer);
};
