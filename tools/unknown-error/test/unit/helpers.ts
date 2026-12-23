const traps = [
    'apply',
    'construct',
    'defineProperty',
    'deleteProperty',
    'get',
    'getOwnPropertyDescriptor',
    'getPrototypeOf',
    'has',
    'isExtensible',
    'ownKeys',
    'preventExtensions',
    'set',
    'setPrototypeOf',
] as const;

/**
 * A Proxy that throws from every trap, the worst value a `catch` can receive.
 *
 * @returns a new hostile Proxy
 */
export const hostileProxy = (): object =>
    new Proxy(
        {},
        Object.fromEntries(
            traps.map(trap => [
                trap,
                () => {
                    throw new Error(`hostile ${trap}`);
                },
            ])
        )
    );

/**
 * An array Proxy that has been revoked, so even `Array.isArray` throws on it.
 *
 * @returns a revoked Proxy
 */
export const revokedArray = (): unknown[] => {
    const { proxy, revoke } = Proxy.revocable<unknown[]>([], {});
    revoke();
    return proxy;
};

/**
 * What a browser passes an `error` listener of the window or a worker. Not every Node.js version has `ErrorEvent`, so
 * this has what one has: getters on its prototype, and its tag.
 */
export class StubErrorEvent {
    public readonly [Symbol.toStringTag] = 'ErrorEvent';
    readonly #message: string;
    readonly #error: unknown;

    /**
     * @param message - how the browser describes what was thrown
     * @param error - what was thrown, or `null` when the script is another site's
     */
    public constructor(message: string, error: unknown) {
        this.#message = message;
        this.#error = error;
    }

    public get message(): string {
        return this.#message;
    }

    public get error(): unknown {
        return this.#error;
    }
}

/**
 * Replaces an error's stack, so tests don't depend on real stack frames.
 *
 * @param error - error to change
 * @param stack - new stack
 * @returns the same error
 */
export const withStack = <E extends Error>(error: E, stack: string | undefined): E =>
    Object.defineProperty(error, 'stack', { value: stack });

/**
 * The frames of a stack that are in this package's own files, which a stack this package creates
 * should start below. Matches both the compiled files and, with source maps, their sources.
 *
 * @param stack - a stack
 * @returns its lines that name a file of the package
 */
export const packageFrames = (stack = ''): string[] =>
    stack.split('\n').filter(line => /\blib\/(?:safe|to-error|walk)\.[jt]s\b/v.test(line));

const originalDescriptor = Object.getOwnPropertyDescriptor(Error, 'isError');

/**
 * Whether the running Node.js has `Error.isError` (24 and later), so tests of the native path can run.
 */
export const hasNativeIsError = originalDescriptor !== undefined;

/**
 * Removes `Error.isError`, as in Node.js before 24, Chrome before 134, Firefox before 138, Safari before 18.4, until `restoreIsError` is called.
 */
export const removeIsError = (): void => {
    Reflect.deleteProperty(Error, 'isError');
};

/**
 * Puts back the `Error.isError` that `removeIsError` removed.
 */
export const restoreIsError = (): void => {
    if (originalDescriptor) {
        Object.defineProperty(Error, 'isError', originalDescriptor);
    } else {
        Reflect.deleteProperty(Error, 'isError');
    }
};

const captureStackTraceDescriptor = Object.getOwnPropertyDescriptor(Error, 'captureStackTrace');

/**
 * Removes `Error.captureStackTrace`, as in runtimes that lack it, until `restoreCaptureStackTrace` is called.
 */
export const removeCaptureStackTrace = (): void => {
    Reflect.deleteProperty(Error, 'captureStackTrace');
};

/**
 * Puts back the `Error.captureStackTrace` that `removeCaptureStackTrace` removed.
 */
export const restoreCaptureStackTrace = (): void => {
    if (captureStackTraceDescriptor) {
        Object.defineProperty(Error, 'captureStackTrace', captureStackTraceDescriptor);
    }
};
