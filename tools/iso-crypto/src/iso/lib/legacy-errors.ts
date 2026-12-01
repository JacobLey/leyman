import { legacyError } from './errors.js';

/**
 * Settle a promise as is, but reject with the error iso-crypto 3 threw in place of an `IsoCryptoError`.
 *
 * @param promise - result of an asynchronous function
 * @returns its value
 * @rejects {unknown} what iso-crypto 3 threw for the failure
 */
const rejectWithLegacyError = async (promise: Promise<unknown>): Promise<unknown> => {
    try {
        return await promise;
    } catch (error) {
        throw legacyError(error);
    }
};

/**
 * Wrap a function to throw, or reject with, the error iso-crypto 3 threw for each failure, in place of its
 * `IsoCryptoError`.
 *
 * @param fn - function to wrap, which may return a promise
 * @returns function of the same type
 */
export const unsafeLegacyErrors = <F extends (...args: never[]) => unknown>(fn: F): F =>
    ((...args: Parameters<F>): unknown => {
        try {
            const result = fn(...args);
            return result instanceof Promise ? rejectWithLegacyError(result) : result;
        } catch (error) {
            throw legacyError(error);
        }
    }) as F;
