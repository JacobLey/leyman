// Options checked at runtime against their types, before the platform sees them. A value outside its type, such as
// an unknown hash name from untyped code, is refused by `node:crypto` and Web Crypto with different errors, or taken
// for another value (an unknown encoding decoded as base64), so both builds throw the same `IsoCryptoInputError`.

import type {
    Curve,
    Encryption,
    Hash,
    HashAlgorithm,
    InputEncoding,
    OutputEncoding,
    Uint8ArrayBuffer,
} from './types.js';
import { IsoCryptoInputError, ownError } from './errors.js';
import { curves } from './math.js';
import { Sizes } from './types.js';

/**
 * Error for an option outside its type. iso-crypto 3 didn't check options, so `iso-crypto/unsafe-legacy-errors`
 * throws a `TypeError`, as JavaScript does for a value of the wrong type.
 *
 * @param message - what the option must be
 * @returns error to throw
 */
export const invalidOption = (message: string): IsoCryptoInputError =>
    ownError(IsoCryptoInputError, message, text => new TypeError(text));

/**
 * Error for text that isn't valid in its encoding, or bytes that have no text in the one asked for, which iso-crypto 3
 * read or wrote all the same, with another result. So it is an unchecked option to `iso-crypto/unsafe-legacy-errors`.
 *
 * @param message - what is wrong, and the encoding to pass instead, never the input
 * @returns error to throw
 */
export const invalidText = (message: string): IsoCryptoInputError => invalidOption(message);

/**
 * Whether a value is an object of named properties: not `null`, a primitive or a function, and not an array, whose
 * entries would be read as properties named by index. `Array.isArray` finds an array of any realm, and a proxy of one.
 *
 * @see {@link https://tc39.es/ecma262/#sec-isarray}
 *
 * @param value - value the caller passed
 * @returns true for an object other than an array
 */
const isObject = (value: unknown): value is Readonly<Record<string, unknown>> =>
    typeof value === 'object' && value !== null && !Array.isArray(value);

/**
 * Check the object of parameters a function takes, before it reads them. Reading a property of `null` or `undefined`
 * throws a `TypeError` that each engine words differently, a primitive would be read as having no properties at all,
 * and an array as having properties named by index, so both builds throw the same error for anything but an object
 * that isn't an array.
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
 * parameter does for `undefined` alone. Anything else that isn't an object, `null` and arrays among them, is refused
 * as `checkParams` refuses it.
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
 * Read an option that turns something on.
 *
 * @param flag - option the caller passed
 * @param name - the option, as the message names it
 * @returns whether it is on, which it isn't when left out
 * @throws {IsoCryptoInputError} unless it is a boolean or `undefined`, so a value such as `'false'` isn't read as on
 */
export const isFlagOn = (flag: unknown, name: string): boolean => {
    if (flag !== undefined && typeof flag !== 'boolean') {
        throw invalidOption(`${name} must be a boolean or undefined`);
    }
    return flag === true;
};

/**
 * A number as a message shows it, or the type of anything else, as not every value converts to a string.
 *
 * @param value - value the caller passed
 * @returns text for the message
 */
export const received = (value: unknown): string =>
    typeof value === 'number' ? String(value) : `a value of type ${typeof value}`;

const outputEncodings = [
    'base64',
    'base64url',
    'hex',
    'utf8',
    'unsafe-lossy-utf8',
] satisfies OutputEncoding[];
const outputEncodingSet = new Set<unknown>(outputEncodings);
const inputEncodingSet = new Set<unknown>([
    ...outputEncodings,
    'unsafe-loose-base64',
    'unsafe-loose-hex',
] satisfies InputEncoding[]);

/**
 * Error for an encoding iso-crypto doesn't support. Neither this nor the error for input that isn't `InputText` lists
 * the unsafe encodings: the errors for text or bytes that need one name it.
 *
 * @returns error to throw
 */
const invalidEncoding = (): IsoCryptoInputError =>
    invalidOption("Encoding must be 'base64', 'base64url', 'hex' or 'utf8'");

/**
 * Refuse an encoding that isn't one of text passed in.
 *
 * @param encoding - encoding the caller passed
 * @throws {IsoCryptoInputError} unless it is an `InputEncoding`
 */
export const checkInputEncoding: (encoding: unknown) => asserts encoding is InputEncoding =
    encoding => {
        if (!inputEncodingSet.has(encoding)) {
            throw invalidEncoding();
        }
    };

/**
 * Refuse an encoding `encode` doesn't write.
 *
 * @param encoding - encoding the caller passed
 * @throws {IsoCryptoInputError} unless it is an `OutputEncoding`
 */
export const checkOutputEncoding: (encoding: unknown) => asserts encoding is OutputEncoding =
    encoding => {
        if (!outputEncodingSet.has(encoding)) {
            throw invalidEncoding();
        }
    };

const { apply } = Reflect;
const typedArrayPrototype = Object.getPrototypeOf(Uint8Array.prototype) as object;
/**
 * The getter of a property, as the platform defines it.
 *
 * @param target - prototype that defines the property
 * @param key - which property's getter
 * @returns the getter, if the platform defines one
 */
const intrinsicGetter = (target: object, key: PropertyKey): (() => unknown) | undefined =>
    // eslint-disable-next-line @typescript-eslint/unbound-method -- A getter taken to call on any value, which is its use
    Object.getOwnPropertyDescriptor(target, key)?.get;

// Read once, when the module loads, so a caller can't change them later, and called on the caller's value with
// `Reflect.apply`. Each reads the value's internal slots, as `node:crypto` and Web Crypto do, where its properties
// (`buffer`, `byteLength`, `Symbol.toStringTag`) are the caller's to define, on the value or on a subclass.
/**
 * Every typed array's `Symbol.toStringTag`: its internal name, or `undefined` for anything that isn't a typed array.
 *
 * @see {@link https://tc39.es/ecma262/#sec-get-%typedarray%.prototype-%symbol.tostringtag%}
 */
const typedArrayName = intrinsicGetter(typedArrayPrototype, Symbol.toStringTag)!;
const viewedBuffer = intrinsicGetter(typedArrayPrototype, 'buffer')!;
const viewByteOffset = intrinsicGetter(typedArrayPrototype, 'byteOffset')!;
const viewByteLength = intrinsicGetter(typedArrayPrototype, 'byteLength')!;
/**
 * `ArrayBuffer.prototype.byteLength`, which throws for a `SharedArrayBuffer`, of any realm.
 *
 * @see {@link https://tc39.es/ecma262/#sec-get-arraybuffer.prototype.bytelength}
 */
const bufferByteLength = intrinsicGetter(ArrayBuffer.prototype, 'byteLength')!;
/**
 * `ArrayBuffer.prototype.resizable`, on engines that have resizable buffers. Where it is missing, no buffer is one.
 *
 * @see {@link https://tc39.es/ecma262/#sec-get-arraybuffer.prototype.resizable}
 */
const bufferResizable = intrinsicGetter(ArrayBuffer.prototype, 'resizable');

/**
 * Whether a value is a `Uint8Array`, from this realm or another (an iframe, a `node:vm` context), where `instanceof
 * Uint8Array` only finds this realm's. A subclass such as Node.js's `Buffer` is one too, and a `Uint8ClampedArray`
 * isn't.
 *
 * @param value - value the caller passed
 * @returns true for a `Uint8Array`
 */
const isUint8Array = (value: unknown): value is Uint8Array =>
    apply(typedArrayName, value, []) === 'Uint8Array';

/**
 * Whether a buffer is a `SharedArrayBuffer`. Asked of `ArrayBuffer.prototype.byteLength`, rather than `instanceof
 * SharedArrayBuffer`, so a buffer from another realm is caught too, and so the check needs no global
 * `SharedArrayBuffer`, which browsers only define on cross-origin isolated pages while shared WebAssembly memory is a
 * `SharedArrayBuffer` on any.
 *
 * @param buffer - buffer behind the caller's bytes
 * @returns true for a `SharedArrayBuffer`
 */
const isShared = (buffer: ArrayBufferLike): boolean => {
    try {
        apply(bufferByteLength, buffer, []);
        return false;
    } catch {
        return true;
    }
};

/**
 * Whether a buffer is a resizable `ArrayBuffer`.
 *
 * @param buffer - buffer behind the caller's bytes, never a `SharedArrayBuffer`
 * @returns true for a resizable `ArrayBuffer`
 */
const isResizable = (buffer: ArrayBuffer): boolean =>
    bufferResizable !== undefined && apply(bufferResizable, buffer, []) === true;

/**
 * Error for bytes outside `Uint8ArrayBuffer`. iso-crypto 3 didn't check them, so `iso-crypto/unsafe-legacy-errors`
 * throws a `TypeError`, as for any input outside its type.
 *
 * @param message - what the bytes must not be
 * @returns error to throw
 */
const invalidBytes = (message: string): IsoCryptoInputError =>
    invalidOption(`Input bytes must not be backed by ${message}`);

/**
 * A new view of this realm's `Uint8Array` on the caller's bytes, which is all that is read of them after: the same
 * memory, but none of the caller's properties, prototype or realm. Built from the internal slots, so what the checks
 * see is what `node:crypto` and Web Crypto read.
 *
 * Refuses bytes on a buffer Web Crypto refuses, or with none left to read:
 * - backed by a `SharedArrayBuffer`, as Web Crypto refuses them where `node:crypto` accepts them, so both builds refuse
 * them first, whether they reach Web Crypto or not.
 * - backed by a resizable `ArrayBuffer`, as Web Crypto refuses them too (its buffer sources aren't
 * `[AllowResizable]`), where `node:crypto` accepts them. Their length can change between the checks and the call.
 * - backed by a detached `ArrayBuffer` (transferred, as by `postMessage` or `structuredClone`), which `node:crypto`
 * and Web Crypto read as empty where other functions throw a `TypeError`. A typed array can't be made on one, which
 * finds it on every engine, `ArrayBuffer.prototype.detached` or not.
 *
 * @see {@link https://webidl.spec.whatwg.org/#AllowShared}
 *
 * @see {@link https://webidl.spec.whatwg.org/#AllowResizable}
 *
 * @see {@link https://tc39.es/ecma262/#sec-initializetypedarrayfromarraybuffer}
 *
 * @param bytes - a `Uint8Array` the caller passed, of any realm
 * @returns bytes to read
 * @throws {IsoCryptoInputError} for bytes backed by a `SharedArrayBuffer`, or a resizable or detached `ArrayBuffer`
 */
const toOwnBytes = (bytes: Uint8Array): Uint8ArrayBuffer => {
    const buffer = apply(viewedBuffer, bytes, []) as ArrayBuffer;
    if (isShared(buffer)) {
        throw invalidBytes('a SharedArrayBuffer, which Web Crypto refuses');
    }
    if (isResizable(buffer)) {
        throw invalidBytes('a resizable ArrayBuffer, which Web Crypto refuses');
    }
    const byteOffset = apply(viewByteOffset, bytes, []) as number;
    const byteLength = apply(viewByteLength, bytes, []) as number;
    try {
        return new Uint8Array(buffer, byteOffset, byteLength);
    } catch {
        throw invalidBytes('a detached ArrayBuffer, which has no bytes left to read');
    }
};

/**
 * `InputText` as iso-crypto reads it: text and its encoding, or bytes to read as they are.
 */
export type ReadInputText =
    | { readonly text: string; readonly encoding: InputEncoding }
    | { readonly text: Uint8ArrayBuffer; readonly encoding: 'raw' };

/**
 * Read text the caller passed as `InputText`, once: each property of an object is read a single time, and what was
 * checked is what is returned, so a getter can't give the check one value and the caller another.
 *
 * @param input - input the caller passed
 * @returns the text and its encoding, with bytes as `toOwnBytes` returns them
 * @throws {IsoCryptoInputError} unless it is a string, a `Uint8Array` (of any realm), text with an encoding, or bytes
 * with `raw`, and for bytes `toOwnBytes` refuses
 */
export const readInputText = (input: unknown): ReadInputText => {
    if (typeof input === 'string') {
        return { text: input, encoding: 'utf8' };
    }
    if (isUint8Array(input)) {
        return { text: toOwnBytes(input), encoding: 'raw' };
    }
    if (isObject(input)) {
        const { text, encoding } = input;
        if (encoding === 'raw' && isUint8Array(text)) {
            return { text: toOwnBytes(text), encoding };
        }
        if (typeof text === 'string' && inputEncodingSet.has(encoding)) {
            return { text, encoding: encoding as InputEncoding };
        }
    }
    throw invalidOption(
        "Input must be a string, a Uint8Array, { text: string, encoding: 'base64', 'base64url', 'hex' or 'utf8' } " +
            "or { text: Uint8Array, encoding: 'raw' }"
    );
};

const sha2Sizes = new Set<unknown>([Sizes.KEY_256, Sizes.KEY_384, Sizes.KEY_512]);
/**
 * A copy of a hash algorithm, from a single read of each property.
 *
 * @param hash - hash the caller passed
 * @returns the copy, or `null` unless it is SHA1, or SHA2 of a supported size
 */
const copyHashAlgorithm = (hash: unknown): HashAlgorithm | null => {
    if (!isObject(hash)) {
        return null;
    }
    const { algorithm, size } = hash;
    if (algorithm === 'SHA1') {
        return size === undefined || size === Sizes.KEY_160 ? { algorithm } : null;
    }
    return algorithm === 'SHA2' && sha2Sizes.has(size)
        ? { algorithm, size: size as Extract<HashAlgorithm, { algorithm: 'SHA2' }>['size'] }
        : null;
};
const HASH_ALGORITHMS = "{ algorithm: 'SHA1' } or { algorithm: 'SHA2', size: 256, 384 or 512 }";

/**
 * Read a hash algorithm, where hashing can't be skipped.
 *
 * @param hash - hash the caller passed
 * @returns a copy of it, which is all that is read after
 * @throws {IsoCryptoInputError} unless it is SHA1, or SHA2 of a supported size
 */
export const readHashAlgorithm = (hash: unknown): HashAlgorithm => {
    const copy = copyHashAlgorithm(hash);
    if (copy === null) {
        throw invalidOption(`Hash must be ${HASH_ALGORITHMS}`);
    }
    return copy;
};

/**
 * Read a hash, which may be `raw` to skip hashing.
 *
 * @param hash - hash the caller passed
 * @returns `raw`, or a copy of the hash algorithm, which is all that is read after
 * @throws {IsoCryptoInputError} unless it is `raw`, SHA1, or SHA2 of a supported size
 */
export const readHash = (hash: unknown): Hash => {
    const copy = hash === 'raw' ? hash : copyHashAlgorithm(hash);
    if (copy === null) {
        throw invalidOption(`Hash must be 'raw', ${HASH_ALGORITHMS}`);
    }
    return copy;
};

const gcmSizes = new Set<unknown>([Sizes.KEY_128, Sizes.KEY_256]);
// eslint-disable-next-line @typescript-eslint/no-deprecated -- Still accepted outside GCM
const aesSizes = new Set<unknown>([...gcmSizes, Sizes.KEY_192]);

/**
 * Read an encryption algorithm.
 *
 * @param encryption - encryption the caller passed
 * @returns a copy of it, from a single read of each property, which is all that is read after
 * @throws {IsoCryptoInputError} unless it is AES-CBC or AES-CTR of 128, 192 or 256 bits, or AES-GCM of 128 or 256
 */
export const readEncryption = (encryption: unknown): Encryption => {
    if (isObject(encryption)) {
        const { cipher, mode, size } = encryption;
        const isValid =
            cipher === 'AES' &&
            (mode === 'GCM'
                ? gcmSizes.has(size)
                : (mode === 'CBC' || mode === 'CTR') && aesSizes.has(size));
        if (isValid) {
            return { cipher, mode, size } as Encryption;
        }
    }
    throw invalidOption(
        "Encryption must be { cipher: 'AES', mode: 'CBC' or 'CTR', size: 128, 192 or 256 } " +
            "or { cipher: 'AES', mode: 'GCM', size: 128 or 256 }"
    );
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
 * Check a key derivation algorithm, after `undefined` defaulted to PBKDF2.
 *
 * @param algorithm - algorithm the caller passed
 * @throws {IsoCryptoInputError} unless it is `PBKDF2` or `HKDF`
 */
const deriveAlgorithms = new Set<unknown>(['PBKDF2', 'HKDF']);
export const checkDeriveAlgorithm: (algorithm: unknown) => asserts algorithm is 'HKDF' | 'PBKDF2' =
    algorithm => {
        if (!deriveAlgorithms.has(algorithm)) {
            throw invalidOption("Key derivation algorithm must be 'PBKDF2' or 'HKDF'");
        }
    };
