import type * as Hash from '#hash';
import { decodeCopy } from '#encode';
import { hash as hashInput } from '#hash';
import { Algorithms } from './iso/lib/types.js';

export type { Hash, HashAlgorithm } from './iso/lib/types.js';

/**
 * Hash provided text with the given algorithm.
 *
 * @param input - text to hash
 * @param [algorithm] - hash algorithm to use, defaults to SHA256. With `raw`, the output is a copy of the input's bytes.
 * @returns hashed output, on memory of its own
 */
export const hash: (typeof Hash)['hash'] = async (input, algorithm) =>
    // Within the package, `raw` gives the input's own memory
    hashInput(algorithm === Algorithms.RAW ? decodeCopy(input) : input, algorithm);
