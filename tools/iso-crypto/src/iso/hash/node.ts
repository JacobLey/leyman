import type { HashAlgorithm } from '#internal/iso/lib/types.js';
import type * as HashMethods from './types.js';
import { createHash } from 'node:crypto';
import { decode } from '#encode';
import { ownBytes } from '#internal/iso/lib/bytes-length.js';
import { readHash } from '#internal/iso/lib/options.js';
import { Algorithms, defaultHash } from '#internal/iso/lib/types.js';

const hashAlgorithm = ({ algorithm, size }: HashAlgorithm): string =>
    algorithm === 'SHA1' ? 'SHA1' : `sha${size}`;

export const hash: (typeof HashMethods)['hash'] = async (input, hashOption = defaultHash) => {
    const algorithm = readHash(hashOption);
    const decoded = decode(input);

    return algorithm === Algorithms.RAW
        ? decoded
        : ownBytes(createHash(hashAlgorithm(algorithm)).update(decoded).digest());
};
