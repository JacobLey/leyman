import { inspect } from 'node:util';

/**
 * Marks an `ExpectedError`. Registered with `Symbol.for`, so an error from one copy of entry-script is still
 * recognized by another: a CLI and `haywire-launcher` can each depend on their own copy.
 */
const expectedErrorBrand = Symbol.for('entry-script.ExpectedError');

/**
 * A failure the user caused, such as a bad flag, a missing input or a failed check, rather than a bug.
 *
 * Thrown (or rejected) from `main`, it is printed as its message and its `cause` chain, without a stack, and the
 * process exits with code 1. Any other error is left to Node, which prints it with its stack, for a bug.
 */
export class ExpectedError extends Error {
    static {
        Object.defineProperty(this.prototype, expectedErrorBrand, { value: true });
    }

    public override readonly name: string = 'ExpectedError';
}

/**
 * Whether a value is an `ExpectedError`, from this or any other copy of entry-script.
 *
 * @param value - a caught value
 * @returns true for an `ExpectedError`
 */
export const isExpectedError = (value: unknown): value is ExpectedError =>
    value instanceof Error &&
    (value as Partial<Record<typeof expectedErrorBrand, unknown>>)[expectedErrorBrand] === true;

/**
 * The text printed for an `ExpectedError`: its message, then a `Caused by: <name>: <message>` line for each
 * cause. No stacks, as the failure is not in the code.
 *
 * @param error - error thrown from `main`
 * @returns its message and causes, one per line
 */
export const formatExpectedError = (error: Error): string => {
    const lines = [error.message];
    // A cause may point back up the chain
    const seen = new Set<unknown>([error]);
    for (
        let cause: unknown = error.cause;
        cause !== undefined && !seen.has(cause);
        cause = cause instanceof Error ? cause.cause : undefined
    ) {
        seen.add(cause);
        const description =
            cause instanceof Error ? [cause.name, cause.message].join(': ') : inspect(cause);
        lines.push(`Caused by: ${description}`);
    }
    return lines.join('\n');
};
