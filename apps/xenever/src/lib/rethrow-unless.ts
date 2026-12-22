/**
 * Rethrows an error unless it's of the class expected, so that a bug is never reported as a problem with the
 * user's schema or document.
 *
 * @param error - a caught value
 * @param expected - the class of error the caller handles
 * @throws {unknown} `error` itself, when it isn't an instance of `expected`
 */
export const rethrowUnless: <T extends Error>(
    error: unknown,
    expected: abstract new (...args: never[]) => T
) => asserts error is T = (error, expected) => {
    if (!(error instanceof expected)) {
        throw error;
    }
};
