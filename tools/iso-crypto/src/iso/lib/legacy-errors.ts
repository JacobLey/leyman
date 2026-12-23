import type * as Hmac from '#internal/iso/hmac/types.js';
import type { InputEncoding } from './types.js';
import { decode } from '#encode';
import { legacyError } from './errors.js';
import { readInputText } from './options.js';

/**
 * The encoding that reads text as iso-crypto 3 did, for each of this version's, some of which are stricter.
 */
const iso3Encodings: Readonly<Record<InputEncoding, InputEncoding>> = {
    base64: 'unsafe-loose-base64',
    base64url: 'unsafe-loose-base64',
    hex: 'unsafe-loose-hex',
    utf8: 'unsafe-lossy-utf8',
    'unsafe-loose-base64': 'unsafe-loose-base64',
    'unsafe-loose-hex': 'unsafe-loose-hex',
    'unsafe-lossy-utf8': 'unsafe-lossy-utf8',
};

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

/**
 * Wrap `verifyHmac` as `unsafeLegacyErrors` does, and to throw what iso-crypto 3 threw for a signature that isn't hex or
 * base64 at all, which now resolves `false`. A signature iso-crypto 3 read, but no version matches, resolves `false`.
 *
 * @param verifyHmac - function to wrap
 * @returns function of the same type
 */
export const unsafeLegacyVerifyHmac = (
    verifyHmac: (typeof Hmac)['verifyHmac']
): (typeof Hmac)['verifyHmac'] =>
    unsafeLegacyErrors(async (params, options) => {
        const isVerified = await verifyHmac(params, options);
        if (!isVerified) {
            const { text, encoding } = readInputText(params.signature);
            if (encoding !== 'raw') {
                // Only to throw for text that it refuses
                decode({ text, encoding: iso3Encodings[encoding] });
            }
        }
        return isVerified;
    });
