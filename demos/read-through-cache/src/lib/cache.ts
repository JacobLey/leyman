import type { GetOptions, Json } from 'lease-cache';
import type { ReadThroughBentoCache } from './ids.js';
import type { ResourceOptions } from './resource.js';
import type { SharedTier } from './shared-tier.js';
import { BentoCache, bentostore } from 'bentocache';
import { CacheBusMessageType } from 'bentocache/types';
import { bind, createModule, singletonScope } from 'haywire';
import { bentoCacheId, cacheConfigId, expiryPolicyId, memoryTierId, sharedTierId } from './ids.js';
import { KeyReads } from './key-reads.js';
import { Resource } from './resource.js';

/**
 * A read-through cache: reads that miss load the value, and cache it for later reads.
 */
export class ReadThroughCache {
    readonly #bento: ReadThroughBentoCache;
    readonly #sharedTier: SharedTier;
    readonly #reads = new KeyReads();

    /**
     * @param bento - BentoCache, with the chosen tiers and expiry
     * @param sharedTier - The tier every instance shares, and how it loads a miss
     */
    public constructor(bento: ReadThroughBentoCache, sharedTier: SharedTier) {
        this.#bento = bento;
        this.#sharedTier = sharedTier;
        // Other instances', through the bus of a synced memory tier. `set` only says there is a newer copy, which
        // replaces one an invalidation dropped before.
        bento.on('bus:message:received', ({ message: { type, keys } }) => {
            if (type !== CacheBusMessageType.Set) {
                for (const key of keys) {
                    this.#reads.drop(key);
                }
            }
        });
    }

    /**
     * Defines a kind of value, read by input: its key and loader are given once, rather than at every read.
     *
     * @param options - Key, loader and TTL
     * @returns Resource, to read and invalidate values by input
     */
    public resource<Input, T extends Json>(options: ResourceOptions<Input, T>): Resource<Input, T> {
        return new Resource(this, options);
    }

    /**
     * Returns the cached value, or calls `load` and caches what it returns. Prefer `resource()`, which derives the
     * key from the input, so a key can't be read with the loader of something else.
     *
     * @param key - Identifies the value, without the prefix
     * @param load - Loads the value from the source of truth
     * @param options - How long to cache this value, in place of the cache's `ttlMs`
     * @returns Cached or loaded value
     */
    public async get<T extends Json>(
        key: string,
        load: () => Promise<T>,
        options: GetOptions<T> = {}
    ): Promise<T> {
        using read = this.#reads.start(key);
        let uncached: { readonly value: T } | undefined;
        const cached = await this.#bento.getOrSet<T | undefined>({
            key,
            factory: async ctx => {
                // BentoCache runs one factory per key at a time, so this may have waited for others
                const shared = read.uncached() as { readonly value: T } | undefined;
                if (shared) {
                    // A copy, as every read returns a value of its own
                    uncached = { value: structuredClone(shared.value) };
                    // eslint-disable-next-line @typescript-eslint/no-confusing-void-expression -- Typed `undefined`, but returns the symbol BentoCache checks for
                    return ctx.skip();
                }
                // Of its own, as a background refresh outlives the read that started it
                using loading = this.#reads.start(key);
                const { value, ttlMs } = await this.#sharedTier.load(key, load, options);
                if (ttlMs === 0 || (this.#sharedTier.refusesOutdated && loading.wasDropped())) {
                    // Not cached by the shared tier, or dropped from it since, so it may already be outdated: kept by
                    // no tier
                    uncached = { value };
                    loading.share(value);
                    // eslint-disable-next-line @typescript-eslint/no-confusing-void-expression -- Typed `undefined`, but returns the symbol BentoCache checks for
                    return ctx.skip();
                }
                // Every tier BentoCache writes keeps the value as long as the shared tier does
                ctx.setOptions({ ttl: ttlMs });
                return value;
            },
        });
        // Skipping leaves BentoCache with no value to return
        return uncached ? uncached.value : (cached as T);
    }

    /**
     * Marks a value stale. With stale-while-revalidate, the next read still returns it while a fresh one loads.
     * Otherwise, the same as `invalidate`.
     *
     * @param key - Value to mark stale
     */
    public async expire(key: string): Promise<void> {
        // The shared tier first: BentoCache tells the other instances to drop their copy, and one that read the
        // key again before the shared tier forgot it would copy the old value back into memory
        this.#reads.drop(key);
        await this.#sharedTier.invalidate(key);
        await this.#bento.expire({ key });
    }

    /**
     * Deletes a value, so the next read loads it.
     *
     * @param key - Value to delete
     */
    public async invalidate(key: string): Promise<void> {
        // The shared tier first, as in `expire`. Reads on their way are noted before that: what they read may still
        // reach memory after BentoCache dropped its copy. A later read's command follows this one to the same node.
        this.#reads.drop(key);
        await this.#sharedTier.invalidate(key);
        await this.#bento.delete({ key });
    }
}

const bentoCacheBinding = bind(bentoCacheId)
    .withDependencies([cacheConfigId, sharedTierId, memoryTierId, expiryPolicyId])
    .withProvider((config, sharedTier, memoryTier, expiry) => {
        const store = memoryTier(sharedTier.layer(bentostore()));
        return new BentoCache({
            // The bus publishes on a channel named after the store. Messages are tagged with the prefix, so other
            // caches already ignore them, but naming the store after the prefix spares them receiving them at all.
            default: config.prefix,
            stores: { [config.prefix]: store },
            prefix: config.prefix,
            ttl: config.ttlMs,
            grace: expiry.graceMs,
            // Return a stale value right away, rather than waiting a while for the fresh one first
            timeout: 0,
            ...(config.onLoadError && { onFactoryError: config.onLoadError }),
            ...(config.emitter && { emitter: config.emitter }),
        });
    })
    .scoped(singletonScope)
    // Closes what BentoCache opened (the bus's connections). Valkey connections belong to the app.
    .withDisposer(async bento => bento.disconnect());

const readThroughCacheBinding = bind(ReadThroughCache)
    .withDependencies([bentoCacheId, sharedTierId])
    .withConstructorProvider()
    .scoped(singletonScope);

/**
 * The cache, without its features. Add one binding for each of:
 *
 * - `cacheConfigId`: the app's settings
 * - `valkeyTopologyId`: `singleNodeTopologyBinding` (needs `valkeyConnectionId`), `shardedTopologyBinding` (needs
 *   a `valkeyShardId` per node), or a `ResizableValkeyTopology` instance
 * - `sharedTierId`: `bentoValkeyTierBinding` or `leaseCacheTierBinding()`
 * - `memoryTierId`: `noMemoryTierBinding`, `memoryTierBinding()` or `syncedMemoryTierBinding()`
 * - `expiryPolicyId`: `waitForFreshBinding` or `staleWhileRevalidateBinding()`
 * - `circuitBreakerId`: `noCircuitBreakerBinding` or `circuitBreakerBinding()`
 *
 * Disposing the container closes what BentoCache opened (the bus's connections), and never the app's
 * Valkey connections.
 */
export const readThroughCacheModule =
    createModule(readThroughCacheBinding).addBinding(bentoCacheBinding);
