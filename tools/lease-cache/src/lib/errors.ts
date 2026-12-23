/**
 * Base of every error `lease-cache` throws.
 */
export abstract class LeaseCacheError extends Error {}

/**
 * A duration Valkey or a timer can't use: not a finite number, not above 0 (`waitMs` and `staleMs` may be 0), or too
 * long.
 */
export class LeaseCacheDurationError extends LeaseCacheError {
    public readonly option: string;
    public readonly value: number;
    /**
     * @param option - Name of the duration
     * @param value - What it was given
     * @param minimum - Lowest valid value, after rounding up: `1`, or `0` where it means "off"
     * @param maximum - Highest valid value
     */
    public constructor(
        option: string,
        value: number,
        minimum: 0 | 1 = 1,
        maximum: number = Number.MAX_SAFE_INTEGER
    ) {
        const lowest = minimum === 0 ? 'of at least 0' : 'above 0';
        const rule =
            Number.isFinite(value) && value > maximum
                ? `at most ${maximum}`
                : `a finite number ${lowest}`;
        super(`Invalid ${option}: ${value}. It must be ${rule}.`);
        this.name = 'LeaseCacheDurationError';
        this.option = option;
        this.value = value;
    }
}

/**
 * A prefix with `{`, which would change the hash tag that keeps a key's value, lease and stale value on one node of a
 * cluster.
 */
export class LeaseCachePrefixError extends LeaseCacheError {
    public readonly prefix: string;
    public constructor(prefix: string) {
        super(`Invalid prefix ${JSON.stringify(prefix)}: must not contain "{"`);
        this.name = 'LeaseCachePrefixError';
        this.prefix = prefix;
    }
}

/**
 * A key that is empty or starts with `}`. Its hash tag would be empty, so a cluster would spread its value, lease and
 * stale value across nodes, and every script on it would fail.
 */
export class LeaseCacheKeyError extends LeaseCacheError {
    public readonly key: string;
    public constructor(key: string) {
        super(`Invalid key ${JSON.stringify(key)}: must not be empty or start with "}"`);
        this.name = 'LeaseCacheKeyError';
        this.key = key;
    }
}

/**
 * The loader returned something JSON can't store, e.g. `undefined`. Caching it would make every later read fail.
 */
export class LeaseCacheValueError extends LeaseCacheError {
    public readonly key: string;
    public constructor(key: string) {
        super(`Loaded value for ${JSON.stringify(key)} is not JSON`);
        this.name = 'LeaseCacheValueError';
        this.key = key;
    }
}

/**
 * What is stored for the key isn't JSON, so something other than this cache wrote it, e.g. another program that uses
 * the same prefix. The parser's error is the `cause`. Reads of the key reject until it is invalidated or runs out.
 */
export class LeaseCacheEntryError extends LeaseCacheError {
    public readonly key: string;
    /**
     * @param key - Identifies the value
     * @param cause - Why it isn't JSON
     */
    public constructor(key: string, cause: unknown) {
        super(`The value stored for key ${JSON.stringify(key)} isn't JSON`, { cause });
        this.name = 'LeaseCacheEntryError';
        this.key = key;
    }
}

/**
 * Valkey, or its client, failed to run a command. The client's own error is the `cause`.
 */
export class LeaseCacheUnavailableError extends LeaseCacheError {
    public readonly key: string;
    /**
     * @param key - Identifies the value the command was for
     * @param cause - What the client rejected with
     */
    public constructor(key: string, cause: unknown) {
        super(`Valkey failed for key ${JSON.stringify(key)}`, { cause });
        this.name = 'LeaseCacheUnavailableError';
        this.key = key;
    }
}
