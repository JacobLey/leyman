import type { HashAlgorithm } from '#internal/iso/lib/types.js';
import type * as HashMethods from './types.js';
import { createHash } from 'node:crypto';
import { decode } from '#encode';
import { checkHash } from '#internal/iso/lib/options.js';
import { Algorithms, defaultHash } from '#internal/iso/lib/types.js';

const hashAlgorithm = ({ algorithm, size }: HashAlgorithm): string =>
    algorithm === 'SHA1' ? 'SHA1' : `sha${size}`;

export const hash: (typeof HashMethods)['hash'] = async (input, algorithm = defaultHash) => {
    checkHash(algorithm);
    const decoded = decode(input);

    return algorithm === Algorithms.RAW
        ? decoded
        : createHash(hashAlgorithm(algorithm)).update(decoded).digest();
};
