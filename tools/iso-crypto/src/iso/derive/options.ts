import type { HashAlgorithm, InputText, Uint8ArrayBuffer } from '#internal/iso/lib/types.js';
import type { HkdfOptions, Pbkdf2Options } from './types.js';
import { decodeCopy } from '#encode';
import { IsoCryptoInputError, ownError } from '#internal/iso/lib/errors.js';
import {
    checkDeriveAlgorithm,
    checkOptions,
    invalidOption,
    readHashAlgorithm,
    received,
} from '#internal/iso/lib/options.js';
import { defaultHash, Sizes } from '#internal/iso/lib/types.js';
import { BITS_PER_BYTE, defaultSize } from './defaults.js';

/**
 * Most blocks of its hash that HKDF derives.
 *
 * @see {@link https://www.rfc-editor.org/rfc/rfc5869#section-2.3}
 */
const HKDF_MAX_BLOCKS = 255;
/**
 * Most PBKDF2 iterations `node:crypto` runs. Chromium and WebKit take more, and run for as long as they're told, so
 * both builds stop at the same count.
 */
const PBKDF2_MAX_ITERATIONS = 2_147_483_647;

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
 * @throws {IsoCryptoInputError} unless the size is a positive multiple of 8
 */
const keySize = (size: number | undefined = defaultSize): number => {
    if (!Number.isSafeInteger(size) || size <= 0 || size % BITS_PER_BYTE !== 0) {
        throw ownError(
            IsoCryptoInputError,
            `Key size must be a positive multiple of 8 bits, got ${received(size)}`,
            message => new RangeError(message)
        );
    }
    return size;
};

/**
 * Check the size of a key derived with HKDF, which derives at most 255 blocks of its hash.
 *
 * `node:crypto` and Web Crypto reject a larger size with different errors, so both builds check first.
 *
 * @param size - key size in bits, defaults to 256
 * @param hash - hash HKDF is built on
 * @returns key size in bits
 * @throws {IsoCryptoInputError} unless the size is a positive multiple of 8, and at most 255 blocks of the hash
 */
const hkdfKeySize = (size: number | undefined, hash: HashAlgorithm): number => {
    const bits = keySize(size);
    const { hashBits, hashName } =
        hash.algorithm === 'SHA1'
            ? { hashBits: Sizes.KEY_160, hashName: 'SHA1' }
            : { hashBits: hash.size, hashName: `SHA${hash.size}` };
    const maxBits = HKDF_MAX_BLOCKS * hashBits;
    if (bits > maxBits) {
        throw ownError(
            IsoCryptoInputError,
            `HKDF with ${hashName} derives at most ${maxBits} bits, got ${bits}`,
            message => new RangeError(message)
        );
    }
    return bits;
};

/**
 * Check the number of PBKDF2 iterations.
 *
 * Web Crypto rounds a fractional count down, where `node:crypto` throws, so both builds throw instead.
 *
 * There is no default, as the same count is needed to derive the key again: the caller has to know it, and store it.
 *
 * @param iterations - PBKDF2 iterations the caller passed, if any
 * @returns PBKDF2 iterations
 * @throws {IsoCryptoInputError} when there is no count, or unless it is a positive integer, at most 2,147,483,647
 */
const pbkdf2Iterations = (iterations: number | undefined): number => {
    if (iterations === undefined) {
        throw invalidOption(
            'PBKDF2 needs iterations, and the same number each time you derive the key. 600_000 gives the keys iso-crypto 4 ' +
                'derived without a number'
        );
    }
    if (!Number.isSafeInteger(iterations) || iterations <= 0) {
        throw ownError(
            IsoCryptoInputError,
            `PBKDF2 iterations must be a positive integer, got ${received(iterations)}`,
            message => new RangeError(message)
        );
    }
    if (iterations > PBKDF2_MAX_ITERATIONS) {
        throw ownError(
            IsoCryptoInputError,
            `PBKDF2 iterations must be at most ${PBKDF2_MAX_ITERATIONS}, got ${iterations}`,
            message => new RangeError(message)
        );
    }
    return iterations;
};

/**
 * Decode the `info` of HKDF.
 *
 * @param info - context for the key, defaults to none
 * @returns decoded, copied
 * @throws {IsoCryptoInputError} for input `decode` refuses
 */
const hkdfInfo = (info: InputText | undefined = ''): Uint8ArrayBuffer => decodeCopy(info);

/**
 * Refuse an option that the algorithm doesn't use, rather than ignore it: two keys that differ only in that option would
 * be the same key.
 *
 * @param option - option the caller passed, which only `usedBy` uses
 * @param name - the option, as the message names it
 * @param usedBy - algorithm that uses it
 * @param algorithm - algorithm the caller asked for
 * @throws {IsoCryptoInputError} unless the option is `undefined`
 */
const refuseUnused = (
    option: unknown,
    name: string,
    usedBy: DeriveOptions['algorithm'],
    algorithm: DeriveOptions['algorithm']
): void => {
    if (option !== undefined) {
        throw invalidOption(
            `${name} is only for ${usedBy}: ${algorithm} does not use it, so leave it out`
        );
    }
};

interface BaseDeriveOptions {
    readonly hash: HashAlgorithm;
    readonly size: number;
    /**
     * As the caller passed it: `filledSecret` checks it.
     */
    readonly unsafeEmptySecret: unknown;
}

/**
 * `deriveKey`'s options, as both builds use them.
 */
export type DeriveOptions = BaseDeriveOptions &
    (
        | { readonly algorithm: 'HKDF'; readonly info: Uint8ArrayBuffer }
        | { readonly algorithm: 'PBKDF2'; readonly iterations: number }
    );

/**
 * Read `deriveKey`'s options, once: each option is read a single time, and what was checked is what is returned, so a
 * getter can't give the check one value and the derivation another.
 *
 * A default is for `undefined` alone, so `null` is refused like any other value outside the option's type.
 *
 * @param [options] - options the caller passed
 * @returns the options, with defaults
 * @throws {IsoCryptoInputError} for options that aren't an object, an option outside its type, one that the algorithm doesn't
 * use, or no `iterations` for PBKDF2
 */
export const readDeriveOptions = (
    options: HkdfOptions | Partial<Pbkdf2Options> = {}
): DeriveOptions => {
    checkOptions(options, "deriveKey's options");
    const {
        algorithm = 'PBKDF2',
        hash: hashOption = defaultHash,
        size,
        iterations,
        info,
        unsafeEmptySecret,
    } = options as Omit<HkdfOptions, 'algorithm' | 'iterations'> &
        Omit<Pbkdf2Options, 'algorithm' | 'info'> & { algorithm?: unknown };
    checkDeriveAlgorithm(algorithm);
    const hash = readHashAlgorithm(hashOption);
    if (algorithm === 'HKDF') {
        refuseUnused(iterations, 'iterations', 'PBKDF2', algorithm);
        return {
            algorithm,
            hash,
            unsafeEmptySecret,
            size: hkdfKeySize(size, hash),
            info: hkdfInfo(info),
        };
    }
    refuseUnused(info, 'info', 'HKDF', algorithm);
    return {
        algorithm,
        hash,
        unsafeEmptySecret,
        size: keySize(size),
        iterations: pbkdf2Iterations(iterations),
    };
};
