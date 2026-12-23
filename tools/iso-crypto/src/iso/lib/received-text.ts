import type { IsoCryptoError } from './errors.js';
import type { InputText, Uint8ArrayBuffer } from './types.js';
import { decodeCopy } from '#encode';
import { IsoCryptoDecryptionError, IsoCryptoInputError, withClass } from './errors.js';
import { readInputText } from './options.js';

// An `IsoCryptoInputError` is for a mistake in the caller's code. What another party sent, a signature or a message, may
// be anything, so text that isn't valid in its encoding is a signature that doesn't match, or a message that doesn't
// decrypt, like any other wrong one.

/**
 * Decode what another party sent.
 *
 * @param input - input the caller passed
 * @param onInvalid - what to do with the error for text that isn't valid in its encoding
 * @returns decoded, copied
 * @throws {IsoCryptoInputError} for input that isn't `InputText`, which is the caller's mistake
 */
const decodeReceived = (
    input: InputText,
    onInvalid: (error: IsoCryptoError) => Uint8ArrayBuffer
): Uint8ArrayBuffer => {
    const read = readInputText(input);
    try {
        return decodeCopy(read);
    } catch (error) {
        if (error instanceof IsoCryptoInputError) {
            return onInvalid(error);
        }
        throw error;
    }
};

/**
 * Decode a signature to check. Text that isn't valid in its encoding gives no bytes at all, which are never a signature,
 * so it doesn't match by the same steps as any other of the wrong length.
 *
 * @param signature - signature the caller passed
 * @returns decoded, copied
 * @throws {IsoCryptoInputError} for a signature that isn't `InputText`
 */
export const decodeSignature = (signature: InputText): Uint8ArrayBuffer =>
    decodeReceived(signature, () => new Uint8Array(0));

/**
 * Decode an encrypted message, or a part of one.
 *
 * @param message - encrypted content, IV or sealed message the caller passed
 * @returns decoded, copied
 * @throws {IsoCryptoDecryptionError} for text that isn't valid in its encoding
 * @throws {IsoCryptoInputError} for a message that isn't `InputText`
 */
export const decodeMessage = (message: InputText): Uint8ArrayBuffer =>
    decodeReceived(message, error => {
        throw withClass(IsoCryptoDecryptionError, error);
    });
