import { hasProperty, isError, isObject, safeGet, safeKeys, safeStringify, safeTag } from '#safe';

/**
 * Longest message a `NonError` keeps, so a huge thrown object doesn't flood logs.
 */
const MAX_MESSAGE_LENGTH = 1000;

/**
 * Wraps a thrown value that was neither an Error nor shaped like one.
 *
 * The message describes the value, and the value itself is kept as `thrown`.
 */
export class NonError extends Error {
    // A field rather than an assignment, which throws when `Error.prototype` is frozen
    public override name = 'NonError' as const;
    public readonly thrown: unknown;

    /**
     * @param thrown - the value that was thrown
     * @param options - standard Error options, such as `cause`
     */
    public constructor(thrown: unknown, options?: ErrorOptions) {
        const message = safeStringify(thrown);
        super(
            message.length > MAX_MESSAGE_LENGTH
                ? `${message.slice(0, MAX_MESSAGE_LENGTH)}…`
                : message,
            options
        );
        this.thrown = thrown;
    }
}

/**
 * A function of this package that the caller called, so a stack can start where it was called.
 */
export type StackEntry = (...args: never[]) => unknown;

/**
 * Restarts the stack of an Error this package created at the call to `entry`, so it shows where the
 * caller called the package rather than the package's own frames.
 *
 * `entry` must be on the call stack: V8 leaves an empty stack when it isn't. Where the runtime has no
 * `Error.captureStackTrace`, the stack is left as the Error was created with.
 *
 * @see https://v8.dev/docs/stack-trace-api#stack-trace-collection-for-custom-exceptions
 *
 * @param error - an Error this package just created
 * @param entry - the public function the caller called
 */
const captureStack = (error: Error, entry: StackEntry): void => {
    // Read on each call, like `Error.isError`, so a polyfill loaded later is still used
    const errorClass = Error as {
        captureStackTrace?: (target: object, constructorOpt?: StackEntry) => void;
    };
    if (typeof errorClass.captureStackTrace === 'function') {
        errorClass.captureStackTrace(error, entry);
    }
};

/**
 * Gives an object a property of its own, whatever its prototype has.
 *
 * @param target - object to change
 * @param key - name of the property
 * @param value - its value
 */
const defineData = (target: object, key: string, value: unknown): void => {
    Object.defineProperty(target, key, {
        configurable: true,
        enumerable: true,
        writable: true,
        value,
    });
};

/**
 * Rebuilds a real Error from an object with a string `message`, such as an error that went through
 * JSON, `postMessage` or an RPC boundary.
 *
 * @param value - object shaped like an error
 * @param message - its message, already read
 * @param entry - the public function the caller called, where a new stack starts
 * @returns a new Error with the object's name, stack, cause and other own properties
 */
const fromErrorLike = (value: object, message: string, entry: StackEntry): Error => {
    const error = hasProperty(value, 'cause')
        ? new Error(message, { cause: safeGet(value, 'cause') })
        : new Error(message);

    const name = safeGet(value, 'name');
    if (typeof name === 'string') {
        // Defined rather than assigned, which throws when `Error.prototype` is frozen
        defineData(error, 'name', name);
    }
    const stack = safeGet(value, 'stack');
    if (typeof stack === 'string') {
        error.stack = stack;
    } else {
        // After the name is set, since V8 writes the `name: message` line when it captures
        captureStack(error, entry);
    }

    for (const key of safeKeys(value)) {
        // Skips keys the Error already has, own or inherited. Besides `message` and friends, that
        // includes `__proto__`, so a JSON-parsed `"__proto__"` key can't replace the prototype.
        if (!Reflect.has(error, key)) {
            defineData(error, key, safeGet(value, key));
        }
    }
    return error;
};

/**
 * What was thrown, for a value that may be the event reporting it.
 *
 * A browser reports what a script didn't catch to the `error` listeners of the window or worker, as an `ErrorEvent` with
 * what was thrown as its `error`. It is `null` when the script is another site's, or the browser doesn't pass it on.
 *
 * @see https://html.spec.whatwg.org/multipage/webappapis.html#the-errorevent-interface
 *
 * @param value - a caught value, or an `ErrorEvent`
 * @returns the event's `error`, or `value` itself when it isn't an event or has none
 */
export const unwrapErrorEvent = (value: unknown): unknown =>
    isObject(value) && !isError(value) && safeTag(value) === '[object ErrorEvent]'
        ? (safeGet(value, 'error') ?? value)
        : value;

/**
 * Converts a value `unwrapErrorEvent` returned to an Error, with a new Error's stack starting at the call to `entry`.
 *
 * @param value - what was thrown
 * @param entry - the public function the caller called
 * @returns `value` when it is already an Error, otherwise a new Error describing it
 */
export const convertError = (value: unknown, entry: StackEntry): Error => {
    if (isError(value)) {
        return value;
    }
    if (isObject(value)) {
        const message = safeGet(value, 'message');
        if (typeof message === 'string') {
            return fromErrorLike(value, message, entry);
        }
    }
    const error = new NonError(value);
    captureStack(error, entry);
    return error;
};

/**
 * Converts any caught value to an Error. Never throws.
 *
 * - Errors, including those from another realm (`vm`, iframes), are returned as-is.
 * - An `ErrorEvent`, as a window's `error` listener gets, gives the Error it was dispatched for, or its `error` converted
 *   as below.
 * - Objects with a string `message` are rebuilt as an Error, keeping their name, stack, cause and
 *   other properties such as `code`. The cause is kept as it is, not converted.
 * - Anything else is wrapped in a {@link NonError}.
 *
 * A new Error's stack starts at the `toError` call, since where the value was thrown is unknown.
 *
 * @param value - a caught value
 * @returns `value` when it is already an Error, otherwise a new Error describing it
 */
export const toError = (value: unknown): Error => convertError(unwrapErrorEvent(value), toError);

const UNREADABLE_MESSAGE = '[unreadable message]';

/**
 * Reads the message of any caught value. Never throws.
 *
 * @param value - a caught value
 * @returns the message of `toError(value)`, or `'[unreadable message]'` when reading `message`
 * throws
 */
export const getErrorMessage = (value: unknown): string => {
    const thrown = unwrapErrorEvent(value);
    // `toError` turns an error-shaped object whose `message` getter throws into a NonError describing
    // the whole object, so check the value's own `message` first, for the same result as an Error's.
    // `has` first, so a Proxy that throws from every trap is still described rather than unreadable.
    if (isObject(thrown) && !isError(thrown) && hasProperty(thrown, 'message')) {
        try {
            Reflect.get(thrown, 'message');
        } catch {
            return UNREADABLE_MESSAGE;
        }
    }
    try {
        const { message } = convertError(thrown, getErrorMessage);
        return safeStringify(message);
    } catch {
        return UNREADABLE_MESSAGE;
    }
};

/**
 * Whether `value` is an Error with the given `code`, such as Node's `ENOENT`.
 *
 * @param value - a caught value
 * @param code - code to match
 * @returns `true` when `value` is an Error whose `code` is `code`, narrowing its type
 */
export const hasCode = <const Code extends number | string>(
    value: unknown,
    code: Code
): value is Error & { readonly code: Code } => isError(value) && safeGet(value, 'code') === code;
