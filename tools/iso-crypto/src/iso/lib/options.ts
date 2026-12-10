// Options checked at runtime against their types, before the platform sees them. A value outside its type, such as
// an unknown hash name from untyped code, is refused by `node:crypto` and Web Crypto with different errors, or taken
// for another value (an unknown encoding decoded as base64), so both builds throw the same `IsoCryptoInputError`.

import type { Curve, Encoding, Encryption, Hash, HashAlgorithm, InputText } from './types.js';
import { IsoCryptoInputError, ownError } from './errors.js';
import { isUint8Array } from './is-uint8-array.js';
import { curves } from './math.js';
import { Sizes } from './types.js';

/**
 * Error for an option outside its type. iso-crypto 3 didn't check options, so `iso-crypto/unsafe-legacy-errors`
 * throws a `TypeError`, as JavaScript does for a value of the wrong type.
 *
 * @param message - what the option must be
 * @returns error to throw
 */
const invalidOption = (message: string): IsoCryptoInputError =>
    ownError(IsoCryptoInputError, message, text => new TypeError(text));

const isObject = (value: unknown): value is Readonly<Record<string, unknown>> =>
    typeof value === 'object' && value !== null;

/**
 * Check the object of parameters a function takes, before it reads them. Reading a property of `null` or `undefined`
 * throws a `TypeError` that each engine words differently, and a primitive would be read as having no properties at
 * all, so both builds throw the same error for anything but an object.
 *
 * @param params - parameters the caller passed
 * @param name - the function and parameter, as the message names them, e.g. `encrypt's params`
 * @returns the parameters
 * @throws {IsoCryptoInputError} unless the parameters are an object
 */
export const checkParams = <T extends object>(params: T, name: string): T => {
    if (!isObject(params)) {
        throw invalidOption(`${name} must be an object`);
    }
    return params;
};

/**
 * Check the object of options a function takes, after `undefined` defaulted to no options (`{}`), as a default
 * parameter does for `undefined` alone. Anything else that isn't an object, `null` among them, is refused as
 * `checkParams` refuses it.
 *
 * @param options - options the caller passed, or `{}` for none
 * @param name - the function and parameter, as the message names them, e.g. `encrypt's options`
 * @throws {IsoCryptoInputError} unless the options are an object
 */
export const checkOptions = (options: unknown, name: string): void => {
    if (!isObject(options)) {
        throw invalidOption(`${name} must be an object or undefined`);
    }
};

/**
 * A number as a message shows it, or the type of anything else, as not every value converts to a string.
 *
 * @param value - value the caller passed
 * @returns text for the message
 */
export const received = (value: unknown): string =>
    typeof value === 'number' ? String(value) : `a value of type ${typeof value}`;

const encodings = new Set<unknown>(['base64', 'base64url', 'hex', 'utf8'] satisfies Encoding[]);

/**
 * Refuse an encoding iso-crypto doesn't support.
 *
 * @param encoding - encoding the caller passed
 * @throws {IsoCryptoInputError} unless it is `base64`, `base64url`, `hex` or `utf8`
 */
export const checkEncoding: (encoding: unknown) => asserts encoding is Encoding = encoding => {
    if (!encodings.has(encoding)) {
        throw invalidOption("Encoding must be 'base64', 'base64url', 'hex' or 'utf8'");
    }
};

/**
 * Refuse bytes backed by a `SharedArrayBuffer`. `Uint8ArrayBuffer` excludes them, as Web Crypto refuses them where
 * `node:crypto` accepts them, so both builds refuse them first, for every input, whether it reaches Web Crypto or not.
 *
 * Read from the buffer's `Symbol.toStringTag` rather than `instanceof SharedArrayBuffer`, so a buffer from another
 * realm (an iframe, a `node:vm` context) is caught too, and so the check needs no global `SharedArrayBuffer`, which
 * browsers only define on cross-origin isolated pages while shared WebAssembly memory is a `SharedArrayBuffer` on any.
 *
 * @see {@link https://webidl.spec.whatwg.org/#AllowShared}
 *
 * @see {@link https://tc39.es/ecma262/#sec-sharedarraybuffer.prototype-%symbol.tostringtag%}
 *
 * @param bytes - bytes the caller passed
 * @throws {IsoCryptoInputError} if a `SharedArrayBuffer` backs them
 */
const checkNotShared = (bytes: Uint8Array): void => {
    if (Object.prototype.toString.call(bytes.buffer) === '[object SharedArrayBuffer]') {
        throw invalidOption(
            'Input bytes must not be backed by a SharedArrayBuffer, which Web Crypto refuses'
        );
    }
};

/**
 * Check text the caller passed as `InputText`.
 *
 * @param input - input the caller passed
 * @throws {IsoCryptoInputError} unless it is a string, a `Uint8Array` (of any realm), text with an encoding, or bytes
 * with `raw`, and for bytes backed by a `SharedArrayBuffer`
 */
export const checkInputText: (input: unknown) => asserts input is InputText = input => {
    if (typeof input === 'string') {
        return;
    }
    if (isUint8Array(input)) {
        checkNotShared(input);
        return;
    }
    if (isObject(input)) {
        if (input.encoding === 'raw' && isUint8Array(input.text)) {
            checkNotShared(input.text);
            return;
        }
        if (typeof input.text === 'string' && encodings.has(input.encoding)) {
            return;
        }
    }
    throw invalidOption(
        "Input must be a string, a Uint8Array, { text: string, encoding: 'base64', 'base64url', 'hex' or 'utf8' } " +
            "or { text: Uint8Array, encoding: 'raw' }"
    );
};

const sha2Sizes = new Set<unknown>([Sizes.KEY_256, Sizes.KEY_384, Sizes.KEY_512]);
const isHashAlgorithm = (hash: unknown): boolean => {
    if (!isObject(hash)) {
        return false;
    }
    if (hash.algorithm === 'SHA1') {
        return hash.size === undefined || hash.size === Sizes.KEY_160;
    }
    return hash.algorithm === 'SHA2' && sha2Sizes.has(hash.size);
};
const HASH_ALGORITHMS = "{ algorithm: 'SHA1' } or { algorithm: 'SHA2', size: 256, 384 or 512 }";

/**
 * Check a hash algorithm, where hashing can't be skipped.
 *
 * @param hash - hash the caller passed
 * @throws {IsoCryptoInputError} unless it is SHA1, or SHA2 of a supported size
 */
export const checkHashAlgorithm: (hash: unknown) => asserts hash is HashAlgorithm = hash => {
    if (!isHashAlgorithm(hash)) {
        throw invalidOption(`Hash must be ${HASH_ALGORITHMS}`);
    }
};

/**
 * Check a hash, which may be `raw` to skip hashing.
 *
 * @param hash - hash the caller passed
 * @throws {IsoCryptoInputError} unless it is `raw`, SHA1, or SHA2 of a supported size
 */
export const checkHash: (hash: unknown) => asserts hash is Hash = hash => {
    if (hash !== 'raw' && !isHashAlgorithm(hash)) {
        throw invalidOption(`Hash must be 'raw', ${HASH_ALGORITHMS}`);
    }
};

const gcmSizes = new Set<unknown>([Sizes.KEY_128, Sizes.KEY_256]);
// eslint-disable-next-line @typescript-eslint/no-deprecated, sonarjs/deprecation -- Still accepted outside GCM
const aesSizes = new Set<unknown>([...gcmSizes, Sizes.KEY_192]);

/**
 * Check an encryption algorithm.
 *
 * @param encryption - encryption the caller passed
 * @throws {IsoCryptoInputError} unless it is AES-CBC or AES-CTR of 128, 192 or 256 bits, or AES-GCM of 128 or 256
 */
export const checkEncryption: (encryption: unknown) => asserts encryption is Encryption =
    encryption => {
        const isValid =
            isObject(encryption) &&
            encryption.cipher === 'AES' &&
            (encryption.mode === 'GCM'
                ? gcmSizes.has(encryption.size)
                : (encryption.mode === 'CBC' || encryption.mode === 'CTR') &&
                  aesSizes.has(encryption.size));
        if (!isValid) {
            throw invalidOption(
                "Encryption must be { cipher: 'AES', mode: 'CBC' or 'CTR', size: 128, 192 or 256 } " +
                    "or { cipher: 'AES', mode: 'GCM', size: 128 or 256 }"
            );
        }
    };

/**
 * Check an elliptic curve.
 *
 * @param curve - curve the caller passed
 * @throws {IsoCryptoInputError} unless it is `p256`, `p384` or `p521`
 */
export const checkCurve: (curve: unknown) => asserts curve is Curve = curve => {
    if (typeof curve !== 'string' || !Object.hasOwn(curves, curve)) {
        throw invalidOption("Curve must be 'p256', 'p384' or 'p521'");
    }
};

/**
 * Check a key derivation algorithm.
 *
 * @param algorithm - algorithm the caller passed, if any
 * @throws {IsoCryptoInputError} unless it is `PBKDF2`, `HKDF` or `undefined`
 */
const deriveAlgorithms = new Set<unknown>([undefined, 'PBKDF2', 'HKDF']);
export const checkDeriveAlgorithm = (algorithm: unknown): void => {
    if (!deriveAlgorithms.has(algorithm)) {
        throw invalidOption("Key derivation algorithm must be 'PBKDF2' or 'HKDF'");
    }
};
