import type { InputText, Uint8ArrayBuffer } from './types.js';
import { decode } from '#encode';
import { IsoCryptoInputError, ownError } from './errors.js';
import { isFlagOn } from './options.js';

/**
 * Decode the secret of an HMAC.
 *
 * WebCrypto refuses an empty HMAC key, where `node:crypto` accepts it, so both reject it for the same
 * result everywhere.
 *
 * @see {@link https://w3c.github.io/webcrypto/#hmac-operations-import-key}
 *
 * @param secret - key the caller passed to `hmac` or `verifyHmac`
 * @returns decoded secret
 * @throws {IsoCryptoInputError} when the secret is empty
 */
export const decodeHmacSecret = (secret: InputText): Uint8ArrayBuffer => {
    const decoded = decode(secret);
    if (decoded.byteLength === 0) {
        throw ownError(
            IsoCryptoInputError,
            'HMAC secret must not be empty',
            message => new RangeError(message)
        );
    }
    return decoded;
};

/**
 * Refuse an empty secret, whose key anyone can compute. It is nearly always a setting that is missing, as in
 * `process.env.KEY ?? ''`.
 *
 * @param secret - decoded secret the caller passed to `encrypt`, `decrypt` or `deriveKey`
 * @param unsafeEmptySecret - option the caller passed, which allows an empty one
 * @returns `secret`, which has at least one byte unless the option allows none
 * @throws {IsoCryptoInputError} when the secret is empty, unless the option is `true`, and for an option that isn't a
 * boolean or `undefined`
 */
export const filledSecret = (
    secret: Uint8ArrayBuffer,
    unsafeEmptySecret: unknown
): Uint8ArrayBuffer => {
    const isEmptyAllowed = isFlagOn(unsafeEmptySecret, 'unsafeEmptySecret');
    if (!isEmptyAllowed && secret.byteLength === 0) {
        throw ownError(
            IsoCryptoInputError,
            'The secret must not be empty. To use an empty one as iso-crypto 4 did, pass the option unsafeEmptySecret: true.',
            message => new RangeError(message)
        );
    }
    return secret;
};
