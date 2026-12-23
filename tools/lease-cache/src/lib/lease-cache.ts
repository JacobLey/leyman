import { randomUUID } from 'node:crypto';
import { setTimeout } from 'node:timers/promises';
import {
    LeaseCacheDurationError,
    LeaseCacheEntryError,
    LeaseCacheKeyError,
    LeaseCachePrefixError,
    LeaseCacheUnavailableError,
    LeaseCacheValueError,
} from './errors.js';
import { fillScript, invalidateScript, readOrLeaseScript, releaseScript } from './scripts.js';

/**
 * A JSON value. Values are stored as JSON, so only JSON survives the round trip: a `Date` would come back as a string.
 * Loaded values are checked with {@link JsonValue}, which also accepts interfaces.
 */
export type Json =
    | boolean
    | number
    | string
    | readonly Json[]
    | { readonly [key: string]: Json }
    | null;

/**
 * `T` where it is JSON, and `never` where it isn't, such as a `Date`, a function or `undefined`. Unlike {@link Json},
 * it accepts interfaces: `get` and `read` check a loaded value against it when the value isn't `Json`. An optional
 * property may be left out, as JSON drops it.
 *
 * @template T - Loaded value to check
 */
export type JsonValue<T> = [T] extends [Json]
    ? T
    : T extends boolean | number | string | null
      ? T
      : T extends readonly unknown[]
        ? { [K in keyof T]: JsonValue<T[K]> }
        : T extends (...args: never) => unknown
          ? never
          : T extends object
            ? { [K in keyof T]: K extends string ? JsonValue<T[K]> : never }
            : never;

/**
 * The one command needed from a Valkey (or Redis) client. An ioredis `Redis` or `Cluster` fits as is.
 *
 * A read waits for `eval` to settle, however long that takes, so set the client's own time limit (`commandTimeout` for
 * ioredis): by default, most clients wait for Valkey to come back.
 */
export interface LeaseCacheConnection {
    eval: (script: string, numKeys: number, ...args: (number | string)[]) => Promise<unknown>;
}

export interface LeaseCacheOptions {
    /**
     * Connection to run the scripts on. The cache never closes it.
     */
    readonly connection: LeaseCacheConnection;
    /**
     * Prefix of every key, so several caches can share a server. Must not contain `{`, which would change the
     * keys' hash tag.
     */
    readonly prefix: string;
    /**
     * How long a loaded value is cached, in milliseconds, unless `get` is given its own. Every duration is rounded
     * up to a whole millisecond.
     */
    readonly ttlMs: number;
    /**
     * How long a reader may load before its lease runs out and another reader can take over, in milliseconds.
     * Longer than a load usually takes. A load that outlives its lease still returns, but caches nothing.
     */
    readonly leaseMs: number;
    /**
     * How often a reader checks again while another reader loads, in milliseconds.
     */
    readonly pollMs: number;
    /**
     * How long a reader waits on another reader's load before loading itself, in milliseconds. It then caches
     * nothing, as it holds no lease. Bounds how long a stuck load can stall everyone else.
     */
    readonly waitMs: number;
    /**
     * After `invalidate()`, how long the old value is kept as stale, in milliseconds. A reader that would wait on
     * another reader's load returns the stale value instead, right away. Off (`0`) by default.
     *
     * Only for reads that accept data from before the last change. A stale value is only returned, never cached.
     */
    readonly staleMs?: number;
    /**
     * Called once for each read that finds another reader loading the key, and waits on it, e.g. to count how
     * many loads the leases saved.
     */
    readonly onWait?: (key: string) => void;
    /**
     * Called when a load outlived its lease, so what it loaded wasn't cached. If a key's loads usually do, it is never
     * cached, and nothing else says so: raise `leaseMs` above how long they take.
     *
     * Not called for a load that lost its lease to `invalidate()` before then, which is what an invalidation is for.
     *
     * @param key - Identifies the value
     * @param elapsedMs - How long after taking the lease the value was there to cache. At least `leaseMs`
     */
    readonly onLeaseExpired?: (key: string, elapsedMs: number) => void;
    /**
     * Called when Valkey fails (it is down, or a command times out). Given, a read then loads the value without
     * caching it (`source: 'unavailable'`), so reads keep working while Valkey is down. Without it, the read
     * rejects with that error. The client's own error is its `cause`.
     *
     * `invalidate()` always rejects when Valkey fails: the old value would still be there once Valkey is back.
     */
    readonly onUnavailable?: (error: LeaseCacheUnavailableError, key: string) => void;
}

export interface GetOptions<T> {
    /**
     * How long the loaded value is cached, in milliseconds, in place of the cache's `ttlMs`. A function gets the
     * value, e.g. to cache a missing row for less time than a found one. Must be above 0.
     */
    readonly ttlMs?: number | ((value: T) => number);
}

/**
 * Where a value came from, and so whether it is cached:
 *
 * - `hit`: cached already
 * - `filled`: loaded with the lease, and cached
 * - `lost`: loaded, but the lease was lost (invalidated, or run out) before the value could be cached. Also when the
 *   client lost its connection while caching it and sent the command again, as the second run finds the lease gone:
 *   the value may be cached after all.
 * - `stale`: kept by an invalidation, returned rather than waiting on another reader's load
 * - `timeout`: loaded without a lease, after waiting `waitMs` on another reader's load
 * - `unavailable`: loaded without the cache, as Valkey failed (only with `onUnavailable`)
 */
export type ReadSource = 'filled' | 'hit' | 'lost' | 'stale' | 'timeout' | 'unavailable';

/**
 * A value, and whether it is cached. A cache in front (e.g. a memory tier) should only keep a value for its
 * `ttlMs`: one that isn't cached may already be outdated, or soon be.
 *
 * @template T - The value
 */
export interface ReadResult<T> {
    readonly value: T;
    readonly source: ReadSource;
    /**
     * How much longer Valkey caches the value, in milliseconds. `0` when it isn't cached.
     */
    readonly ttlMs: number;
}

/**
 * Longest a timer can wait: Node.js fires a longer one right away.
 */
const longestTimerMs = 2_147_483_647;

/**
 * Valkey takes whole milliseconds, so durations are rounded up.
 *
 * @param option - Name of the duration, for the error
 * @param value - Duration in milliseconds
 * @param minimum - Lowest valid value: `1`, or `0` where it means "off"
 * @param [maximum] - Highest valid value. Above the default, a number is no longer exact
 * @returns Rounded duration
 * @throws {LeaseCacheDurationError} When not a finite number from `minimum` to `maximum`
 */
const duration = (
    option: string,
    value: number,
    minimum: 0 | 1,
    maximum: number = Number.MAX_SAFE_INTEGER
): number => {
    const rounded = Math.ceil(value);
    // Also false for `NaN`
    if (!(rounded >= minimum && rounded <= maximum)) {
        throw new LeaseCacheDurationError(option, value, minimum, maximum);
    }
    return rounded;
};

/**
 * Stores a loaded value as JSON.
 *
 * @param key - Identifies the value, for the error
 * @param value - Loaded value
 * @returns It, as JSON
 * @throws {LeaseCacheValueError} When it isn't JSON, e.g. `undefined`
 */
const serialize = (key: string, value: unknown): string => {
    const serialized = JSON.stringify(value) as string | undefined;
    if (serialized === undefined) {
        throw new LeaseCacheValueError(key);
    }
    return serialized;
};

/**
 * Reads a stored value.
 *
 * @param key - Identifies the value, for the error
 * @param stored - What Valkey holds
 * @returns Value
 * @throws {LeaseCacheEntryError} When it isn't JSON
 */
const parse = (key: string, stored: string): unknown => {
    try {
        return JSON.parse(stored);
    } catch (error) {
        throw new LeaseCacheEntryError(key, error);
    }
};

/**
 * What `readOrLeaseScript` returns.
 */
type ReadOrLease =
    | readonly ['hit', string, number]
    | readonly ['lease']
    | readonly ['wait', string | null];

type EvalResult<T> =
    | { readonly isOk: false; readonly error: LeaseCacheUnavailableError }
    | { readonly isOk: true; readonly result: T };

/**
 * A check that is about to be sent.
 */
interface Poll {
    readonly at: number;
    readonly answer: Promise<EvalResult<ReadOrLease>>;
}

/**
 * A read-through cache on Valkey (or Redis) with leases, after memcache's leases at Facebook.
 *
 * A reader that misses takes a lease on the key, loads the value, then caches it only if it still holds the lease.
 * That one check gives two guarantees, across every instance sharing the server:
 *
 * - **One load per key at a time.** Other readers find the lease taken, and wait for the value rather than
 *   loading it too.
 * - **No outdated values after an invalidation.** `invalidate()` deletes the lease along with the value, so a load
 *   that started before it (and may have read the old data) can't cache what it read.
 */
export class LeaseCache {
    readonly #options: LeaseCacheOptions & { readonly staleMs: number };
    // Orders the starts of reads and of loads without a lease
    #order = 0;
    // The latest of each kind that reads of a key may join
    readonly #polls = new Map<string, Poll>();
    readonly #loads = new Map<
        string,
        { readonly order: number; readonly value: Promise<unknown> }
    >();

    /**
     * @param options - Connection, and timing of values and leases
     * @throws {LeaseCacheDurationError} When a duration isn't a finite number above 0 (`waitMs` and `staleMs` may
     * be 0), or is too long
     * @throws {LeaseCachePrefixError} When the prefix contains `{`
     */
    public constructor(options: LeaseCacheOptions) {
        if (options.prefix.includes('{')) {
            throw new LeaseCachePrefixError(options.prefix);
        }
        this.#options = {
            ...options,
            ttlMs: duration('ttlMs', options.ttlMs, 1),
            leaseMs: duration('leaseMs', options.leaseMs, 1),
            pollMs: duration('pollMs', options.pollMs, 1, longestTimerMs),
            waitMs: duration('waitMs', options.waitMs, 0),
            staleMs: duration('staleMs', options.staleMs ?? 0, 0),
        };
    }

    /**
     * Returns the cached value, or calls `load` and caches what it returns.
     *
     * @param key - Identifies the value, without the prefix
     * @param load - Loads the value from the source of truth
     * @param [options] - How long to cache this value
     * @returns Cached or loaded value
     * @throws {LeaseCacheDurationError} When `ttlMs` isn't a finite number above 0, or is too long
     * @throws {LeaseCacheEntryError} When what is stored for the key isn't JSON
     * @throws {LeaseCacheValueError} When `load` returns something JSON can't store
     * @throws {LeaseCacheKeyError} When the key is empty, or starts with `}`
     * @throws {LeaseCacheUnavailableError} When Valkey fails, without `onUnavailable`
     */
    public get<T extends Json>(
        key: string,
        load: () => Promise<T>,
        options?: GetOptions<T>
    ): Promise<T>;
    /**
     * As above, for a value typed with interfaces, which TypeScript doesn't treat as `Json`. Checked with
     * {@link JsonValue} instead.
     *
     * @param key - Identifies the value, without the prefix
     * @param load - Loads the value from the source of truth
     * @param [options] - How long to cache this value
     * @returns Cached or loaded value
     */
    public get<T>(
        key: string,
        load: () => Promise<JsonValue<T> & T>,
        options?: GetOptions<T>
    ): Promise<T>;
    /**
     * @inheritdoc
     */
    public async get<T>(
        key: string,
        load: () => Promise<T>,
        options: GetOptions<T> = {}
    ): Promise<T> {
        const { value } = await this.read<T>(key, load as () => Promise<JsonValue<T> & T>, options);
        return value;
    }

    /**
     * As `get`, and also says where the value came from, and how much longer it is cached. For a cache in front
     * of this one, which must not keep a value longer than this one does.
     *
     * @param key - Identifies the value, without the prefix
     * @param load - Loads the value from the source of truth
     * @param [options] - How long to cache this value
     * @returns Cached or loaded value, where it came from, and how long it is cached
     * @rejects {LeaseCacheDurationError} When `ttlMs` isn't a finite number above 0, or is too long
     * @rejects {LeaseCacheEntryError} When what is stored for the key isn't JSON
     * @rejects {LeaseCacheValueError} When `load` returns something JSON can't store
     * @rejects {LeaseCacheKeyError} When the key is empty, or starts with `}`
     * @rejects {LeaseCacheUnavailableError} When Valkey fails, without `onUnavailable`
     */
    public read<T extends Json>(
        key: string,
        load: () => Promise<T>,
        options?: GetOptions<T>
    ): Promise<ReadResult<T>>;
    /**
     * As above, for a value typed with interfaces, which TypeScript doesn't treat as `Json`. Checked with
     * {@link JsonValue} instead.
     *
     * @param key - Identifies the value, without the prefix
     * @param load - Loads the value from the source of truth
     * @param [options] - How long to cache this value
     * @returns Cached or loaded value, where it came from, and how long it is cached
     */
    public read<T>(
        key: string,
        load: () => Promise<JsonValue<T> & T>,
        options?: GetOptions<T>
    ): Promise<ReadResult<T>>;
    /**
     * @inheritdoc
     */
    public async read<T>(
        key: string,
        load: () => Promise<T>,
        options: GetOptions<T> = {}
    ): Promise<ReadResult<T>> {
        const { leaseMs, waitMs } = this.#options;
        const { ttlMs = this.#options.ttlMs } = options;
        const keys = this.#keys(key);
        const token = randomUUID();
        this.#order++;
        const order = this.#order;
        const deadline = performance.now() + waitMs;
        let isWaiting = false;
        let read = await this.#eval<ReadOrLease>(readOrLeaseScript, key, keys, token, leaseMs);
        for (;;) {
            if (!read.isOk) {
                return this.#unavailable(read.error, key, load);
            }
            const [state, value, remainingMs] = read.result;

            if (state === 'hit') {
                return { value: parse(key, value) as T, source: 'hit', ttlMs: remainingMs };
            }

            if (state === 'lease') {
                const leasedAt = performance.now();
                let loaded: T;
                let serialized: string;
                let loadedTtlMs: number;
                try {
                    loaded = await load();
                    serialized = serialize(key, loaded);
                    loadedTtlMs = duration(
                        'ttlMs',
                        typeof ttlMs === 'function' ? ttlMs(loaded) : ttlMs,
                        1
                    );
                } catch (error) {
                    // Nothing will be cached, so free the lease for a waiting reader to take right away
                    await this.#release(key, keys, token);
                    throw error;
                }
                // When the lease was lost, this caches nothing. What was loaded is still returned: it is as fresh
                // as when this read started.
                const filled = await this.#eval(
                    fillScript,
                    key,
                    keys,
                    token,
                    serialized,
                    loadedTtlMs
                );
                if (!filled.isOk) {
                    // Loaded already, so not loaded again
                    return this.#unavailable(filled.error, key, async () => loaded);
                }
                if (filled.result === 1) {
                    return { value: loaded, source: 'filled', ttlMs: loadedTtlMs };
                }
                // Valkey can't tell a lease that ran out from one an invalidation deleted, but time can: until
                // `leaseMs` have passed it was an invalidation, and after that the lease is gone either way
                const elapsedMs = performance.now() - leasedAt;
                if (elapsedMs >= leaseMs) {
                    this.#options.onLeaseExpired?.(key, elapsedMs);
                }
                return { value: loaded, source: 'lost', ttlMs: 0 };
            }

            if (value !== null) {
                // Stale, kept by an invalidation for readers that would otherwise wait
                return { value: parse(key, value) as T, source: 'stale', ttlMs: 0 };
            }
            const leftMs = deadline - performance.now();
            if (leftMs <= 0) {
                return {
                    value: await this.#loadWithoutLease(key, order, load),
                    source: 'timeout',
                    ttlMs: 0,
                };
            }
            if (!isWaiting) {
                isWaiting = true;
                this.#options.onWait?.(key);
            }
            read = await this.#poll(key, keys, token, leftMs);
        }
    }

    /**
     * Deletes a value, so the next read loads it. A load already in progress returns to its caller, but caches
     * nothing. Call after the source of truth changes.
     *
     * With `staleMs`, the old value is kept as stale for that long, for readers that would wait on the next load.
     *
     * Rejects when Valkey fails, even with `onUnavailable`: the value would still be cached once Valkey is back.
     *
     * @param key - Value to delete
     * @rejects {LeaseCacheKeyError} When the key is empty, or starts with `}`
     * @rejects {LeaseCacheUnavailableError} When Valkey fails
     */
    public async invalidate(key: string): Promise<void> {
        const invalidated = await this.#eval(
            invalidateScript,
            key,
            this.#keys(key),
            this.#options.staleMs
        );
        if (!invalidated.isOk) {
            throw invalidated.error;
        }
    }

    /**
     * Checks a key again, `pollMs` from now or once `leftMs` have passed, whichever is sooner. Reads of one key that
     * wait at the same time share the check.
     *
     * A read only joins a check that is yet to be sent. What Valkey answers is then from after the read started, as it
     * would be from a check of its own.
     *
     * @param key - Identifies the value
     * @param keys - Value, lease and stale value keys
     * @param token - This reader's token
     * @param leftMs - How much longer this reader waits
     * @returns What the script returned, or how Valkey failed
     */
    async #poll(
        key: string,
        keys: readonly [string, string, string],
        token: string,
        leftMs: number
    ): Promise<EvalResult<ReadOrLease>> {
        const now = performance.now();
        const next = this.#polls.get(key);
        if (next && next.at <= now + leftMs) {
            const read = await next.answer;
            // The lease is for the reader whose token was sent
            return read.isOk && read.result[0] === 'lease'
                ? { isOk: true, result: ['wait', null] }
                : read;
        }
        const sleepMs = Math.min(this.#options.pollMs, leftMs);
        const at = now + sleepMs;
        const answer = (async () => {
            await setTimeout(sleepMs);
            if (this.#polls.get(key)?.at === at) {
                this.#polls.delete(key);
            }
            return this.#eval<ReadOrLease>(
                readOrLeaseScript,
                key,
                keys,
                token,
                this.#options.leaseMs
            );
        })();
        this.#polls.set(key, { at, answer });
        return answer;
    }

    /**
     * Loads a value without a lease, for a read that waited `waitMs`. Many reads tend to run out of time together, so
     * they share one load.
     *
     * A read only joins a load that started after it did. It then can't get a value from before an invalidation that
     * came before the read, as it couldn't from a load of its own. Another load for the same key may be running, with
     * the lease or for earlier reads, but may have read the old value.
     *
     * @param key - Identifies the value
     * @param order - When the read started
     * @param load - Loads the value
     * @returns Loaded value
     */
    async #loadWithoutLease<T>(key: string, order: number, load: () => Promise<T>): Promise<T> {
        const latest = this.#loads.get(key);
        if (latest && latest.order > order) {
            // A copy, as every read returns a value of its own
            return JSON.parse(serialize(key, await latest.value)) as T;
        }
        this.#order++;
        const started = { order: this.#order, value: load() };
        this.#loads.set(key, started);
        try {
            return await started.value;
        } finally {
            if (this.#loads.get(key) === started) {
                this.#loads.delete(key);
            }
        }
    }

    /**
     * The value's key, its lease's key and its stale value's key. The hash tag (`{...}`) puts all three on the
     * same node of a cluster, which the scripts need, since they touch several.
     *
     * The tag runs from the first `{` to the first `}` after it, so it is the key up to its first `}`, and the same
     * for all three. A cluster hashes the whole key when the tag is empty, so the key can't be empty or start with
     * `}`. The prefix has no `{` (checked by the constructor), so the first `{` is this one.
     *
     * @param key - Identifies the value, without the prefix
     * @returns Value key, lease key, then stale value key
     * @throws {LeaseCacheKeyError} When the key is empty, or starts with `}`
     */
    #keys(key: string): readonly [string, string, string] {
        if (key === '' || key.startsWith('}')) {
            throw new LeaseCacheKeyError(key);
        }
        const tagged = `${this.#options.prefix}:{${key}}`;
        return [`${tagged}:value`, `${tagged}:lease`, `${tagged}:stale`];
    }

    /**
     * Frees the lease. If Valkey fails, the lease runs out after `leaseMs` instead, and the error that made the
     * read give up its lease is the one worth rejecting with.
     *
     * @param key - Identifies the value, for `onUnavailable`
     * @param keys - Value, lease and stale value keys
     * @param token - This reader's token
     */
    async #release(
        key: string,
        keys: readonly [string, string, string],
        token: string
    ): Promise<void> {
        const released = await this.#eval(releaseScript, key, keys, token);
        if (!released.isOk) {
            this.#options.onUnavailable?.(released.error, key);
        }
    }

    /**
     * Runs a script. Valkey failing is returned rather than thrown, so a read can't mistake what the loader, `ttlMs`
     * or `onWait` throws for it.
     *
     * @param script - Lua script
     * @param key - Identifies the value
     * @param keys - Value, lease and stale value keys
     * @param args - Script arguments
     * @returns What the script returned, or how Valkey failed
     */
    async #eval<T>(
        script: string,
        key: string,
        keys: readonly [string, string, string],
        ...args: (number | string)[]
    ): Promise<EvalResult<T>> {
        try {
            const result = await this.#options.connection.eval(
                script,
                keys.length,
                ...keys,
                ...args
            );
            return { isOk: true, result: result as T };
        } catch (error) {
            return { isOk: false, error: new LeaseCacheUnavailableError(key, error) };
        }
    }

    /**
     * Handles Valkey failing during a read: rejects with its error, or with `onUnavailable` reports it and loads
     * the value without caching it.
     *
     * @param error - Holds Valkey's error
     * @param key - Identifies the value, for `onUnavailable`
     * @param load - Loads the value
     * @returns Loaded value, not cached
     * @rejects {LeaseCacheUnavailableError} Without `onUnavailable`
     */
    async #unavailable<T>(
        error: LeaseCacheUnavailableError,
        key: string,
        load: () => Promise<T>
    ): Promise<ReadResult<T>> {
        const { onUnavailable } = this.#options;
        if (!onUnavailable) {
            throw error;
        }
        onUnavailable(error, key);
        return { value: await load(), source: 'unavailable', ttlMs: 0 };
    }
}
