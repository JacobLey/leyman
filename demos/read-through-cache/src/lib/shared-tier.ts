import type { BentoStore } from 'bentocache';
import type { Redis } from 'ioredis';
import type { Binding } from 'haywire';
import type { GetOptions, Json, LeaseCacheOptions } from 'lease-cache';
import { LRUCache } from 'lru-cache';
import { bind, singletonScope } from 'haywire';
import { LeaseCache, LeaseCacheUnavailableError } from 'lease-cache';
import { ValkeyCircuitOpenError } from './circuit-breaker.js';
import { cacheConfigId, circuitBreakerId, sharedTierId, valkeyTopologyId } from './ids.js';
import { ShardedValkeyDriver } from './sharded-valkey-driver.js';

/**
 * A value the shared tier loaded (or found), and how long the tiers in front may keep it.
 *
 * @template T - The value
 */
export interface SharedLoad<T extends Json> {
    readonly value: T;
    /**
     * How long the value is cached, in milliseconds. `0` when the shared tier didn't cache it, so it may already
     * be outdated: no tier keeps it.
     */
    readonly ttlMs: number;
}

/**
 * The tier every instance shares, in Valkey: where values live between instances, and how a miss is loaded.
 */
export interface SharedTier {
    /**
     * Adds the tier to BentoCache's store, when BentoCache manages it.
     */
    readonly layer: (store: BentoStore) => BentoStore;
    /**
     * Whether the tier never caches a load that an invalidation overtook. No tier in front may keep one then either.
     */
    readonly refusesOutdated: boolean;
    /**
     * Loads a value BentoCache missed, through the tier when it caches values itself.
     */
    readonly load: <T extends Json>(
        key: string,
        load: () => Promise<T>,
        options: GetOptions<T>
    ) => Promise<SharedLoad<T>>;
    /**
     * Deletes the key from the tier, when BentoCache doesn't manage it.
     */
    readonly invalidate: (key: string) => Promise<void>;
}

/**
 * BentoCache's own Valkey tier (through `ShardedValkeyDriver`). Each instance that misses a key loads it once,
 * and a load that finishes after an invalidation caches what it read until it expires.
 */
export const bentoValkeyTierBinding = bind(sharedTierId)
    .withDependencies([valkeyTopologyId, cacheConfigId, circuitBreakerId])
    .withProvider((topology, config, breaker): SharedTier => {
        // BentoCache's L2 keys are `<prefix>:<key>`, as this driver stores them
        const elsewhere = new ShardedValkeyDriver(topology, config.prefix, breaker);
        return {
            refusesOutdated: false,
            layer: store =>
                store.useL2Layer({
                    options: {},
                    // BentoCache passes its `prefix` option
                    factory: ({ prefix }: { prefix: string }) =>
                        new ShardedValkeyDriver(topology, prefix, breaker),
                }),
            // BentoCache writes what was loaded to this tier itself, for as long as it keeps it in memory
            load: async (_key, load, { ttlMs = config.ttlMs }) => {
                const value = await load();
                return { value, ttlMs: typeof ttlMs === 'function' ? ttlMs(value) : ttlMs };
            },
            // BentoCache deletes (or expires) the key on its own node. Its `expire()` rewrites the key there alone,
            // so copies elsewhere are deleted here, before it runs.
            invalidate: async key => elsewhere.deleteElsewhere(key),
        };
    })
    .scoped(singletonScope);

export interface LeaseCacheFallbackOptions {
    /**
     * Most values each instance keeps in memory while Valkey is down, least recently used dropped first.
     */
    readonly maxItems: number;
    /**
     * How long each is kept, in milliseconds. Keep it short: while Valkey is down, invalidations from other
     * instances can't reach this one, so this is how long a changed value may still be served.
     */
    readonly ttlMs: number;
    /**
     * Called with each Valkey error a read falls back past.
     */
    readonly onUnavailable?: (error: unknown) => void;
}

export type LeaseCacheTierOptions = Pick<
    LeaseCacheOptions,
    'leaseMs' | 'onWait' | 'pollMs' | 'staleMs' | 'waitMs'
> & {
    /**
     * While Valkey is down, keep loaded values in each instance's memory, rather than fail every read.
     */
    readonly fallback?: LeaseCacheFallbackOptions;
};

/**
 * Lease-cache as the shared tier, in place of BentoCache's: a key missed by every instance is loaded once, and a
 * load that finishes after an invalidation caches nothing.
 *
 * BentoCache keeps only what lease-cache doesn't do: the memory tier, its sync, and grace periods. Stale values
 * are then only kept in memory, so stale-while-revalidate needs a memory tier. The exception is `staleMs`: after
 * an `expire()` or `invalidate()`, lease-cache keeps the old value for instances that would wait on the next load.
 *
 * @param options - Lease timing, and how long to keep stale values
 * @returns Binding for `sharedTierId`
 */
export const leaseCacheTierBinding = (
    options: LeaseCacheTierOptions
): Binding<
    typeof sharedTierId,
    [typeof valkeyTopologyId, typeof cacheConfigId, typeof circuitBreakerId],
    false
> =>
    bind(sharedTierId)
        .withDependencies([valkeyTopologyId, cacheConfigId, circuitBreakerId])
        .withProvider((topology, { prefix, ttlMs }, breaker): SharedTier => {
            const { fallback, ...leaseOptions } = options;
            // One lease cache per node: lease-cache works on one connection, and the topology picks it per key
            const caches = new WeakMap<Redis, LeaseCache>();
            const cacheOn = (connection: Redis): LeaseCache => {
                let cache = caches.get(connection);
                if (!cache) {
                    cache = new LeaseCache({ ...leaseOptions, connection, prefix, ttlMs });
                    caches.set(connection, cache);
                }
                return cache;
            };
            // Wrapped, as an LRU can't hold `null`
            const memory =
                fallback &&
                new LRUCache<string, { readonly value: Json }>({
                    max: fallback.maxItems,
                    ttl: fallback.ttlMs,
                });
            return {
                layer: store => store,
                refusesOutdated: true,
                load: async <T extends Json>(
                    key: string,
                    load: () => Promise<T>,
                    readOptions: GetOptions<T>
                ): Promise<SharedLoad<T>> => {
                    // Keeps what was loaded before Valkey failed
                    let loaded: { readonly value: T } | undefined;
                    const tracked = async (): Promise<T> => {
                        const value = await load();
                        loaded = { value };
                        return value;
                    };
                    const connection = topology.connectionFor(key);
                    try {
                        breaker.check(connection);
                        // How long lease-cache keeps the value, so memory keeps it no longer, and never keeps one
                        // lease-cache didn't cache (a load that lost its lease, a stale value)
                        return await cacheOn(connection).read(key, tracked, readOptions);
                    } catch (error) {
                        if (error instanceof LeaseCacheUnavailableError) {
                            breaker.failed(connection);
                        } else if (!(error instanceof ValkeyCircuitOpenError)) {
                            // The loader's, or an option or key lease-cache refused
                            throw error;
                        }
                        if (!memory) {
                            throw error;
                        }
                        fallback.onUnavailable?.(error);
                        // A key holds the same kind of value on every read (see `resource()`). Not set again on a
                        // hit, which would restart its TTL: a value read often would never expire.
                        const kept = memory.get(key) as { readonly value: T } | undefined;
                        if (kept && !loaded) {
                            return { value: kept.value, ttlMs: 0 };
                        }
                        const value = loaded ? loaded.value : await load();
                        memory.set(key, { value });
                        // Kept by the fallback alone: BentoCache's tiers would keep it past an invalidation
                        return { value, ttlMs: 0 };
                    }
                },
                invalidate: async key => {
                    // Dropped from memory even when Valkey is down, which the invalidation then rejects for
                    memory?.delete(key);
                    // On each node the topology sends invalidations to: a lease there is deleted too, harmlessly.
                    // Tried even while a node's breaker is open: one skipped would leave a changed value cached.
                    await Promise.all(
                        topology.invalidationConnections(key).map(async connection => {
                            try {
                                await cacheOn(connection).invalidate(key);
                            } catch (error) {
                                if (error instanceof LeaseCacheUnavailableError) {
                                    breaker.failed(connection);
                                }
                                throw error;
                            }
                        })
                    );
                },
            };
        })
        .scoped(singletonScope);
