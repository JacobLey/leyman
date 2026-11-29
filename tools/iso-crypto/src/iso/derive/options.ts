import { BITS_PER_BYTE, defaultIterations, defaultSize } from './defaults.js';

/**
 * Check the size of a derived key.
 *
 * `node:crypto` and Web Crypto reject other sizes with different errors, and for a size of 0, Web Crypto returns an
 * empty key where `node:crypto` throws. Checking first makes both builds throw the same error.
 *
 * @see {@link https://w3c.github.io/webcrypto/#pbkdf2-operations-derive-bits}
 *
 * @param size - key size in bits, defaults to 256
 * @returns key size in bits
 * @throws {RangeError} unless the size is a positive multiple of 8
 */
export const keySize = (size: number | undefined = defaultSize): number => {
    if (!Number.isSafeInteger(size) || size <= 0 || size % BITS_PER_BYTE !== 0) {
        throw new RangeError(`Key size must be a positive multiple of 8 bits, got ${size}`);
    }
    return size;
};

/**
 * Check the number of PBKDF2 iterations.
 *
 * Web Crypto rounds a fractional count down, where `node:crypto` throws, so both builds throw instead.
 *
 * @param iterations - PBKDF2 iterations, defaults to 600,000
 * @returns PBKDF2 iterations
 * @throws {RangeError} unless the count is a positive integer
 */
export const pbkdf2Iterations = (iterations: number | undefined = defaultIterations): number => {
    if (!Number.isSafeInteger(iterations) || iterations <= 0) {
        throw new RangeError(`PBKDF2 iterations must be a positive integer, got ${iterations}`);
    }
    return iterations;
};
