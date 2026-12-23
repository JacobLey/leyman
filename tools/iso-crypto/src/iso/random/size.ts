import { IsoCryptoInputError, ownError } from '#internal/iso/lib/errors.js';
import { received } from '#internal/iso/lib/options.js';

/**
 * Most bytes `node:crypto`'s `randomBytes` returns.
 */
const MAX_RANDOM_BYTES = 2_147_483_647;

/**
 * Check how many random bytes are asked for, by `node:crypto`'s rule.
 *
 * A browser returns no bytes for `NaN`, and as many as it can allocate past `node:crypto`'s limit, where `node:crypto`
 * throws, so both builds check first. Both platforms round a fraction down, which hides a mistake in how the size was
 * computed, so it is refused.
 *
 * @see {@link https://nodejs.org/api/crypto.html#cryptorandombytessize-callback}
 *
 * @param size - number of bytes
 * @returns number of bytes
 * @throws {IsoCryptoInputError} unless the size is a whole number from 0 to 2,147,483,647
 */
export const randomSize = (size: number): number => {
    if (!Number.isSafeInteger(size) || size < 0 || size > MAX_RANDOM_BYTES) {
        throw ownError(
            IsoCryptoInputError,
            `Random byte count must be a whole number from 0 to ${MAX_RANDOM_BYTES}, got ${received(size)}`,
            message => new RangeError(message)
        );
    }
    return size;
};
