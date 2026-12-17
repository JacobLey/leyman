/**
 * Thrown when a chained hook or test executes where the context of the hook it is chained from is not available:
 * before that hook has run, or outside the suite that declares it.
 *
 * Context can only flow forward, so hooks must execute in the order they are registered.
 * Frameworks that reverse (or parallelize) hook execution cannot support chained context.
 *
 * The message names the hook chained from, and `cause` is an error created where it is declared.
 */
export class HookOrderError extends Error {
    public constructor(
        // eslint-disable-next-line unicorn/prefer-options-parameter -- An Error's own signature: `(message, options)`
        message = 'Chained hook executed before the hook it is chained from. Ensure the test framework runs hooks in the order they are registered.',
        options?: ErrorOptions
    ) {
        super(message, options);
        this.name = 'HookOrderError';
    }
}

/**
 * Thrown when a hook returns a value other than a plain object, `undefined` or `null`.
 *
 * Only a plain object's own properties are merged into the context, so the methods of a class instance (or the
 * items of an array) would be typed on the context but missing from it.
 */
export class HookContextError extends Error {
    public constructor(received: string, options?: ErrorOptions) {
        super(
            `Hook returned ${received}, but must return a plain object, undefined or null. Only a plain object's own properties are merged into the context, so wrap the value in one, such as \`return { client }\`.`,
            options
        );
        this.name = 'HookContextError';
    }
}
