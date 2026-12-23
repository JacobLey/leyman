/**
 * Base class of every error iso-crypto throws. Node.js and the browser throw the same class, with the same message,
 * for the same failure, with the platform's own error as the `cause` where the platform reported it.
 */
export abstract class IsoCryptoError extends Error {}

/**
 * Decrypting failed: the encrypted content, IV, secret or additional data differ from what was encrypted, or a sealed
 * message isn't one sealed for the private key and `info`. That includes encrypted content, an IV or a sealed message
 * that is text not valid in its encoding, and an IV of the wrong size. GCM, which sealed messages use, detects any change. CBC
 * detects content that isn't a whole number of blocks or has invalid padding, so it detects most wrong secrets, but not
 * every one, and CTR detects nothing.
 */
export class IsoCryptoDecryptionError extends IsoCryptoError {
    public override readonly name: string = 'IsoCryptoDecryptionError';
}

/**
 * Input can't be used: an option outside its type (such as an unknown hash name from untyped code or a cast), params or
 * options that aren't an object (such as `null` or an array), input that isn't `InputText` (such as bytes backed by a
 * `SharedArrayBuffer`, or a resizable or detached `ArrayBuffer`), text that isn't valid in its encoding (but for a
 * signature, which doesn't match, and an encrypted message, which doesn't decrypt), a size or count out of range, options that don't work together, or a key that isn't valid (a raw GCM key
 * of the wrong size, an empty HMAC secret, an ECC private key outside the curve's range, or an ECC public key that
 * isn't a point on the curve or is in hybrid form). So can any input to a browser page without `crypto.subtle`, which
 * browsers only provide in a secure context.
 */
export class IsoCryptoInputError extends IsoCryptoError {
    public override readonly name: string = 'IsoCryptoInputError';
}

/**
 * Makes the error iso-crypto 3 threw for the same failure as each error, which `iso-crypto/unsafe-legacy-errors`
 * throws in its place. Only that entry calls it, so the main entry never builds an error it doesn't throw.
 */
const legacyErrors = new WeakMap<object, () => unknown>();

/**
 * The error iso-crypto 3 threw for the same failure.
 *
 * @param error - a caught value
 * @returns what iso-crypto 3 threw, or the value itself when it isn't an error iso-crypto threw
 */
export const legacyError = (error: unknown): unknown => {
    // `WeakMap#get` finds nothing for a primitive, rather than throw
    const makeLegacy = legacyErrors.get(error as object);
    return makeLegacy ? makeLegacy() : error;
};

type IsoCryptoErrorClass<E extends IsoCryptoError> = new (
    message: string,
    options?: ErrorOptions
) => E;

/**
 * An error for a failure the platform reported. Its cause is the platform's error, which iso-crypto 3 threw as is.
 *
 * @param errorClass - class of the failure
 * @param message - what failed, the same on every platform
 * @param cause - what the platform threw
 * @returns error to throw
 */
export const platformError = <E extends IsoCryptoError>(
    errorClass: IsoCryptoErrorClass<E>,
    message: string,
    cause: unknown
): E => {
    // eslint-disable-next-line new-cap -- A class passed in, which naming-convention spells as any parameter
    const error = new errorClass(message, { cause });
    legacyErrors.set(error, () => cause);
    return error;
};

/**
 * An error for a failure iso-crypto detects itself, the same way on every platform.
 *
 * @param errorClass - class of the failure
 * @param message - what failed
 * @param [legacy] - makes the error iso-crypto 3 threw, from the message, when `iso-crypto/unsafe-legacy-errors` asks.
 * Left out for a failure only of functions iso-crypto 3 didn't have.
 * @returns error to throw
 */
export const ownError = <E extends IsoCryptoError>(
    errorClass: IsoCryptoErrorClass<E>,
    message: string,
    legacy?: (message: string) => Error
): E => {
    // eslint-disable-next-line new-cap -- A class passed in, which naming-convention spells as any parameter
    const error = new errorClass(message);
    if (legacy) {
        legacyErrors.set(error, () => legacy(message));
    }
    return error;
};

/**
 * The same failure as another error, as an error of another class: with its message, its cause if it has one, and the
 * error iso-crypto 3 threw.
 *
 * @param errorClass - class of the failure
 * @param error - error iso-crypto made
 * @returns error to throw
 */
export const withClass = <E extends IsoCryptoError>(
    errorClass: IsoCryptoErrorClass<E>,
    error: IsoCryptoError
): E => {
    // eslint-disable-next-line new-cap -- A class passed in, which naming-convention spells as any parameter
    const converted = new errorClass(error.message, 'cause' in error ? { cause: error.cause } : {});
    legacyErrors.set(converted, () => legacyError(error));
    return converted;
};
