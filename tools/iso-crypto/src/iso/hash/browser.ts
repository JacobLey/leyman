import type { HashAlgorithm, Uint8ArrayBuffer } from '#internal/iso/lib/types.js';
import type * as HashMethods from './types.js';
import { decode } from '#encode';
import { readHash } from '#internal/iso/lib/options.js';
import { subtleCrypto } from '#internal/iso/lib/subtle.js';
import { Algorithms, defaultHash } from '#internal/iso/lib/types.js';

const hashAlgorithm = ({ algorithm, size }: HashAlgorithm): string =>
    algorithm === 'SHA1' ? 'SHA-1' : `SHA-${size}`;

export const hash: (typeof HashMethods)['hash'] = async (
    input,
    hashOption = defaultHash
): Promise<Uint8ArrayBuffer> => {
    const algorithm = readHash(hashOption);
    const decoded = decode(input);

    if (algorithm === Algorithms.RAW) {
        return decoded;
    }

    const buffer = await subtleCrypto().digest(hashAlgorithm(algorithm), decoded);
    return new Uint8Array(buffer);
};
