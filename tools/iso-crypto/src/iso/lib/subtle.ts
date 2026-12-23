import { IsoCryptoInputError, ownError } from './errors.js';

/**
 * Web Crypto's `crypto.subtle`, which the browser build does all but random bytes with.
 *
 * Read on each call, so a module that only needs the rest still loads without it.
 *
 * @see {@link https://w3c.github.io/webcrypto/#Crypto-interface} (`[SecureContext]`)
 *
 * @returns the interface of the page or worker
 * @throws {IsoCryptoInputError} where the browser leaves it out, on a page that isn't a secure context
 */
export const subtleCrypto = (): SubtleCrypto => {
    const { subtle } = crypto as { readonly subtle?: SubtleCrypto };
    if (!subtle) {
        throw ownError(
            IsoCryptoInputError,
            'This page has no `crypto.subtle`: browsers only provide it in a secure context, such as HTTPS or localhost',
            // Reading a property of `undefined`, whose message differs between browsers
            message => new TypeError(message)
        );
    }
    return subtle;
};
