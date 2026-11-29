/**
 * Base of every error `idempotency-keys` throws.
 */
export abstract class IdempotencyKeysError extends Error {}

/**
 * The `Idempotency-Key` header can't be read: more than one header, a malformed Structured Field String, or a key
 * that isn't 1 to 255 characters of `0x20` to `0x7E`. `handle()` answers it with a `400`.
 */
export class IdempotencyKeyHeaderError extends IdempotencyKeysError {
    public readonly values: readonly string[];
    public constructor(values: readonly string[]) {
        super(`Invalid Idempotency-Key header: ${JSON.stringify(values)}`);
        this.name = 'IdempotencyKeyHeaderError';
        this.values = values;
    }
}

/**
 * An option out of range: a duration that isn't a whole number of milliseconds above 0 (`waitMs` may be 0), a
 * `leaseMs` not below `ttlMs`, an empty name or one Postgres can't hold, a scope, operation or key that is empty or
 * not well-formed Unicode, or a method, target or fingerprint header name that isn't well-formed Unicode.
 */
export class IdempotencyKeysOptionError extends IdempotencyKeysError {
    public readonly option: string;
    public readonly value: unknown;
    public constructor(option: string, value: unknown, reason: string) {
        super(`Invalid ${option} ${JSON.stringify(value)}: ${reason}`);
        this.name = 'IdempotencyKeysOptionError';
        this.option = option;
        this.value = value;
    }
}

/**
 * A request header value with a character above `U+00FF`, which no HTTP request can hold: `fetch`'s `Headers` gives
 * each byte received as one character up to `U+00FF`, and the fingerprint hashes it back as that byte.
 */
export class IdempotencyKeysHeaderValueError extends IdempotencyKeysError {
    public readonly header: string;
    public readonly value: string;
    public constructor(header: string, value: string) {
        super(`Header ${header} holds a character above U+00FF: ${JSON.stringify(value)}`);
        this.name = 'IdempotencyKeysHeaderValueError';
        this.header = header;
        this.value = value;
    }
}

/**
 * `handle()` was given a request whose body was already read, so it can't be fingerprinted, nor run.
 */
export class IdempotencyKeysBodyUsedError extends IdempotencyKeysError {
    public constructor() {
        super('The request body was already read: handle() needs it unread');
        this.name = 'IdempotencyKeysBodyUsedError';
    }
}

/**
 * The Valkey client replied with text, not bytes, which would change a binary body: thrown by the first claim on such
 * a client. Give the store an `eval` whose replies are bytes, e.g. ioredis's `callBuffer('EVAL', ...)`.
 */
export class IdempotencyKeysReplyError extends IdempotencyKeysError {
    public constructor() {
        super(
            'The Valkey connection replied with text: its eval must reply with bytes, e.g. ioredis callBuffer'
        );
        this.name = 'IdempotencyKeysReplyError';
    }
}

/**
 * An attempt was ended with a response a replay couldn't send, as `fetch`'s `Response` wouldn't build it: a status
 * that isn't an integer from 200 to 599, or a body with a `204`, `205` or `304`. Thrown before the respond policy is
 * asked and before the store is touched, so the attempt still holds the key, to respond again or release.
 */
export class IdempotencyKeysResponseError extends IdempotencyKeysError {
    public readonly status: number;
    public constructor(status: number, reason: string) {
        super(`A response with status ${status} can't be replayed: ${reason}`);
        this.name = 'IdempotencyKeysResponseError';
        this.status = status;
    }
}

/**
 * An attempt was renewed on a store without the optional `renew` operation, such as one written before it existed.
 */
export class IdempotencyKeysRenewUnsupportedError extends IdempotencyKeysError {
    public constructor() {
        super('The store has no renew operation, so an attempt on it can not be renewed');
        this.name = 'IdempotencyKeysRenewUnsupportedError';
    }
}
