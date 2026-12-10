import { cachified } from '@epic-web/cachified';
import { createKeyv } from '@keyv/redis';
import { BentoCache, bentostore } from 'bentocache';
import { redisDriver } from 'bentocache/drivers/redis';
import { createCache } from 'cache-manager';
import { redisCacheAdapter } from 'cachified-redis-adapter';
import { Redis } from 'ioredis';
import { createClient } from 'redis';
import { LeaseCache } from 'lease-cache';

/**
 * One instance of an app (a process, a pod) with its own cache in front of the shared Valkey: its own
 * connection, and whatever the library keeps in memory, such as the loads in flight it merges.
 */
export interface CacheInstance {
    /**
     * Returns the cached value, or loads and caches it.
     */
    readonly get: (key: string, load: () => Promise<string>) => Promise<string>;
    /**
     * Deletes the value, after the source of truth changed.
     */
    readonly invalidate: (key: string) => Promise<void>;
    /**
     * Closes its connection. Also how a scenario crashes it, since nothing a library cleans up on close is in Valkey.
     */
    readonly close: () => Promise<void>;
}

/**
 * How to set an instance up.
 */
export interface InstanceOptions {
    /**
     * Valkey to connect to.
     */
    readonly url: string;
    /**
     * Prefix of its keys, so no run or library sees another's.
     */
    readonly prefix: string;
    /**
     * Name of its connection, so its commands can be counted.
     */
    readonly name: string;
    /**
     * Called when a read waits on another reader's load, for a library that says so.
     */
    readonly onWait?: () => void;
}

/**
 * A library in the comparison, set up as its documentation shows with Valkey as its only store: the tier lease-cache
 * covers. A memory tier in front would only add another copy of what is in Valkey.
 */
export interface Library {
    /**
     * Name shown in the report.
     */
    readonly name: string;
    /**
     * Its npm package, for its version and link.
     */
    readonly packageName: string;
    /**
     * Other npm packages its setup needs, such as its Valkey client or store.
     */
    readonly with: readonly string[];
    readonly connect: (options: InstanceOptions) => Promise<CacheInstance>;
}

/**
 * How long a value is cached, for every library.
 */
export const ttlMs = 60_000;

/**
 * Timing of lease-cache. The lease is short, so the crash scenario doesn't wait long for it to run out, and `waitMs` is
 * longer, so a reader takes over the lease rather than giving up on it.
 */
const leaseMs = 500;
const pollMs = 10;
const waitMs = 5000;
export const leaseCacheTiming = { leaseMs, pollMs, waitMs } as const;

/**
 * How long `@keyv/redis` tries to connect before giving up on a command. Without it, a command waits for Valkey to come
 * back, however long that takes.
 */
const keyvConnectionTimeoutMs = 200;

/**
 * Valkey errors are what the scenarios look at, through what each library does with them, so the clients' error
 * events are only listened to, to keep them from crashing the process or logging.
 */
const ignore = (): void => {};

/**
 * An ioredis connection that rejects a command while it is disconnected, rather than queueing it until Valkey is
 * back. A connection that fails is kept: it keeps reconnecting, as an app's would when started with Valkey
 * down.
 *
 * @param url - Valkey to connect to
 * @param name - what Valkey lists it as
 * @returns the connection, once it is ready or has failed
 */
const ioredisConnection = async (url: string, name: string): Promise<Redis> => {
    const connection = new Redis(url, {
        connectionName: name,
        enableOfflineQueue: false,
        lazyConnect: true,
    });
    connection.on('error', ignore);
    try {
        await connection.connect();
    } catch {
        // Valkey is down, so its commands reject until it is back
    }
    return connection;
};

/**
 * The library the comparison is about, with `onUnavailable` so reads keep working while Valkey is down.
 */
export const leaseCacheLibrary: Library = {
    name: 'lease-cache',
    packageName: 'lease-cache',
    with: ['ioredis'],
    connect: async ({ url, prefix, name, onWait }: InstanceOptions): Promise<CacheInstance> => {
        const connection = await ioredisConnection(url, name);
        const cache = new LeaseCache({
            connection,
            prefix,
            ttlMs,
            ...leaseCacheTiming,
            onWait: () => onWait?.(),
            onUnavailable: ignore,
        });
        return {
            get: async (key, load) => cache.get(key, load),
            invalidate: async key => cache.invalidate(key),
            close: async () => {
                connection.disconnect();
            },
        };
    },
};

/**
 * The top read-through caches for Node.js that can store in Valkey.
 */
export const alternativeLibraries: readonly Library[] = [
    {
        name: 'BentoCache',
        packageName: 'bentocache',
        with: ['ioredis'],
        connect: async ({ url, prefix, name }: InstanceOptions): Promise<CacheInstance> => {
            const connection = await ioredisConnection(url, name);
            const bento = new BentoCache({
                default: 'valkey',
                stores: {
                    valkey: bentostore().useL2Layer(redisDriver({ connection, prefix })),
                },
            });
            return {
                get: async (key, load) => bento.getOrSet({ key, ttl: ttlMs, factory: load }),
                invalidate: async key => {
                    await bento.delete({ key });
                },
                close: async () => bento.disconnect(),
            };
        },
    },
    {
        name: 'cache-manager',
        packageName: 'cache-manager',
        with: ['keyv', '@keyv/redis'],
        connect: async ({ url, prefix, name }: InstanceOptions): Promise<CacheInstance> => {
            const keyv = createKeyv(
                { url, name },
                { namespace: prefix, connectionTimeout: keyvConnectionTimeoutMs }
            );
            keyv.on('error', ignore);
            const cache = createCache({ stores: [keyv], ttl: ttlMs });
            return {
                get: async (key, load) => cache.wrap(key, load),
                invalidate: async key => {
                    await cache.del(key);
                },
                close: async () => {
                    await cache.disconnect();
                },
            };
        },
    },
    {
        name: 'cachified',
        packageName: '@epic-web/cachified',
        with: ['cachified-redis-adapter', 'redis'],
        connect: async ({ url, prefix, name }: InstanceOptions): Promise<CacheInstance> => {
            // Rejects a command while disconnected, as the ioredis connections do
            const client = createClient({ url, name, disableOfflineQueue: true });
            client.on('error', ignore);
            // `connect()` settles only once connected, and keeps retrying meanwhile
            const readyOrFailed = new Promise(resolve => {
                client.once('ready', resolve).once('error', resolve);
            });
            await Promise.race([client.connect(), readyOrFailed]);
            const cache = redisCacheAdapter(client);
            return {
                get: async (key, load) =>
                    cachified({ cache, key: `${prefix}:${key}`, ttl: ttlMs, getFreshValue: load }),
                invalidate: async key => {
                    await cache.delete(`${prefix}:${key}`);
                },
                close: async () => {
                    client.destroy();
                },
            };
        },
    },
];
