import type * as Random from './types.js';
import { randomSize } from './size.js';

const { crypto } = globalThis;

/**
 * Most bytes `getRandomValues` fills in a single call.
 */
const MAX_RANDOM_BYTES = 0x10000;

export const randomBytes: (typeof Random)['randomBytes'] = async size => {
    const length = randomSize(size);
    const bytes = new Uint8Array(length);
    for (let i = 0; i < length; i += MAX_RANDOM_BYTES) {
        crypto.getRandomValues(bytes.subarray(i, i + MAX_RANDOM_BYTES));
    }
    return bytes;
};
