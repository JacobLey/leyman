import type { EventEmitter } from 'node:events';
import type { DeferredPromise } from 'p-defer';
import type {
    CacheConfig,
    LeaseCacheTierOptions,
    Resource,
    TopologyOptions,
    ValkeyNode,
} from '@leyman/demo-read-through-cache';
import { on, once } from 'node:events';
import { errors } from 'bentocache';
import { expectTypeOf } from 'expect-type';
import { Redis } from 'ioredis';
import pDefer from 'p-defer';
import {
    bentoValkeyTierBinding,
    cacheConfigId,
    circuitBreakerBinding,
    createReadThroughCache,
    leaseCacheTierBinding,
    memoryTierBinding,
    noCircuitBreakerBinding,
    noMemoryTierBinding,
    ReadThroughCache,
    readThroughCacheModule,
    ResizableValkeyTopology,
    shardedTopologyBinding,
    singleNodeTopologyBinding,
    staleWhileRevalidateBinding,
    syncedMemoryTierBinding,
    ValkeyCircuitOpenError,
    valkeyConnectionId,
    valkeyShardId,
    valkeyTopologyId,
    waitForFreshBinding,
} from '@leyman/demo-read-through-cache';
import { expect } from '@leyman/expect';
import { bind, createContainer } from 'haywire';
import { beforeEach, suite } from 'mocha-chain';
import { createRendezvousHash } from 'weighted-rendezvous-hash';
import { cacheEvents } from '#test/helpers/events.js';
import { controlledLoader } from '#test/helpers/loader.js';
import {
    uniquePrefix,
    unreachableValkey,
    valkeyNodes,
    valkeyUrl,
    waitForSubscribers,
} from '#test/helpers/valkey.js';

/**
 * Long enough to never run out during a test, so tests never depend on timing.
 */
const lease: LeaseCacheTierOptions = { leaseMs: 60_000, pollMs: 1, waitMs: 60_000 };

/**
 * Resolves once the emitter receives a bus message of the given type.
 *
 * @param emitter - Emitter passed to the instance
 * @param type - Bus message type, such as `delete`
 */
const busMessage = async (emitter: EventEmitter, type: string): Promise<void> => {
    for await (const [{ message }] of on(emitter, 'bus:message:received')) {
        if ((message as { type: string }).type === type) {
            return;
        }
    }
};

suite('ReadThroughCache', () => {
    const withInstances = beforeEach(() => {
        const prefix = uniquePrefix();
        const config = (extra: Partial<CacheConfig> = {}) =>
            bind(cacheConfigId).withInstance({ prefix, ttlMs: 60_000, ...extra });
        // The app's own connection: the cache uses it, but must never close it
        const connection = new Redis(valkeyUrl(1));

        /**
         * The plainest cache: one node, BentoCache's own Valkey tier, no memory tier, no grace, no circuit breaker. Each test swaps in the features it
         * is about with `replaceBinding()`.
         */
        const baseline = readThroughCacheModule
            .addBinding(config())
            .addBinding(bind(valkeyConnectionId).withInstance(connection))
            .addBinding(singleNodeTopologyBinding)
            .addBinding(noMemoryTierBinding)
            .addBinding(waitForFreshBinding)
            .addBinding(bentoValkeyTierBinding)
            .addBinding(noCircuitBreakerBinding);

        const containers: AsyncDisposable[] = [];
        /**
         * Each instance stands in for a separate process (e.g. a pod): its own BentoCache, memory tier and
         * locks, sharing only Valkey with the others.
         *
         * @param module - Cache bindings
         * @returns Cache, disposed after the test
         */
        const instance = (module: typeof baseline = baseline): ReadThroughCache => {
            const container = createContainer(module);
            containers.push(container);
            return container.get(ReadThroughCache);
        };
        return { prefix, config, connection, baseline, instance, containers };
    });

    withInstances.afterEach(async ({ connection, containers }) => {
        await Promise.all(containers.map(async container => container[Symbol.asyncDispose]()));
        await connection.quit();
    });

    suite('get', () => {
        withInstances.test('Loads a missing key', async ({ instance }) => {
            const value = instance().get('key', async () => ({ id: 1 }));

            expectTypeOf(value).toEqualTypeOf<Promise<{ id: number }>>();
            expect(await value).to.deep.equal({ id: 1 });
        });

        withInstances.test('Serves a cached key without loading it again', async ({ instance }) => {
            const cache = instance();
            let loads = 0;
            const load = async (): Promise<string> => {
                loads++;
                return 'value';
            };

            await cache.get('key', load);
            await cache.get('key', load);

            expect(loads).to.equal(1);
        });

        withInstances.test(
            'Caches null, so a missing row is not looked up again',
            async ({ instance }) => {
                const cache = instance();
                await cache.get('key', async () => null);

                expect(await cache.get('key', async () => 'value')).to.equal(null);
            }
        );

        withInstances.test('Shares cached keys between instances', async ({ instance }) => {
            await instance().get('key', async () => 'first');

            expect(await instance().get('key', async () => 'second')).to.equal('first');
        });

        withInstances.test('Loads concurrent misses once per instance', async ({ instance }) => {
            const cache = instance();
            const loader = controlledLoader<string>();

            const values = Promise.all([
                cache.get('key', loader.load),
                cache.get('key', loader.load),
                cache.get('key', loader.load),
            ]);
            await loader.resolve(1, 'value');

            expect(await values).to.deep.equal(['value', 'value', 'value']);
            expect(loader.calls()).to.equal(1);
        });

        withInstances.test(
            'Loads a shared miss once per instance, without a lease',
            async ({ instance }) => {
                const loader = controlledLoader<string>();

                const values = Promise.all([
                    instance().get('key', loader.load),
                    instance().get('key', loader.load),
                ]);
                // Both instances missed before either loaded
                await Promise.all([loader.called(1), loader.called(2)]);
                await Promise.all([loader.resolve(1, 'value'), loader.resolve(2, 'value')]);

                expect(await values).to.deep.equal(['value', 'value']);
            }
        );

        withInstances.test(
            'Caches a value for the ttlMs given to get',
            async ({ connection, instance, prefix }) => {
                await instance().get('key', async () => 'value', { ttlMs: 5000 });

                expect(await connection.pttl(`${prefix}:key`)).to.be.within(1, 5000);
            }
        );

        withInstances.test(
            'Caches a value for the ttlMs computed from it',
            async ({ connection, instance, prefix }) => {
                const cache = instance();
                // A missing row may be created soon, so it is cached for less time
                const ttlMs = (value: string | null): number => (value === null ? 5000 : 30_000);

                await cache.get('missing', async () => null, { ttlMs });
                await cache.get('found', async () => 'value', { ttlMs });

                expect(await connection.pttl(`${prefix}:missing`)).to.be.within(1, 5000);
                expect(await connection.pttl(`${prefix}:found`)).to.be.within(5001, 30_000);
            }
        );

        withInstances.test('Rejects with what the loader threw', async ({ instance }) => {
            const failure = new Error('Database is down');

            const error: unknown = await expect(
                instance().get('key', async () => {
                    throw failure;
                })
            ).to.be.rejectedWith(errors.E_FACTORY_ERROR);

            expect(error).to.have.property('cause', failure);
        });

        withInstances.test('Caches nothing when loading fails', async ({ instance }) => {
            const cache = instance();
            await expect(
                cache.get('key', async () => {
                    throw new Error('Database is down');
                })
            ).to.be.rejected;

            expect(await cache.get('key', async () => 'value')).to.equal('value');
        });
    });

    suite('invalidate', () => {
        withInstances.test('Loads an invalidated key again', async ({ instance }) => {
            const cache = instance();
            await cache.get('key', async () => 'old');

            await cache.invalidate('key');

            expect(await cache.get('key', async () => 'new')).to.equal('new');
        });

        withInstances.test(
            'Leaves copies in memory on other instances, without sync',
            async ({ baseline, instance }) => {
                const withMemory = baseline.replaceBinding(memoryTierBinding({ maxItems: 100 }));
                const [first, second] = [instance(withMemory), instance(withMemory)];
                await first.get('key', async () => 'old');
                await second.get('key', async () => 'unused');

                await first.invalidate('key');

                expect(await second.get('key', async () => 'new')).to.equal('old');
            }
        );

        withInstances.test(
            'Drops copies in memory on every instance, with sync',
            async ({ baseline, config, instance, prefix }) => {
                const emitter = cacheEvents();
                const synced = baseline.replaceBinding(syncedMemoryTierBinding({ maxItems: 100 }));
                const [first, second] = [
                    instance(synced),
                    instance(synced.replaceBinding(config({ emitter }))),
                ];
                await first.get('key', async () => 'old');
                await second.get('key', async () => 'unused');
                await waitForSubscribers(`bentocache.notifications:${prefix}`, 2);

                const received = busMessage(emitter, 'delete');
                await first.invalidate('key');
                await received;

                expect(await second.get('key', async () => 'new')).to.equal('new');
            }
        );
    });

    suite('staleWhileRevalidate', () => {
        withInstances.test('Loads an expired key again, without it', async ({ instance }) => {
            const cache = instance();
            await cache.get('key', async () => 'stale');

            await cache.expire('key');

            expect(await cache.get('key', async () => 'fresh')).to.equal('fresh');
        });

        const withStale = withInstances.beforeEach(async ({ baseline, config, instance }) => {
            const emitter = cacheEvents();
            const cache = instance(
                baseline
                    .replaceBinding(staleWhileRevalidateBinding({ graceMs: 120_000 }))
                    .replaceBinding(config({ emitter }))
            );
            await cache.get('key', async () => 'stale');
            await cache.expire('key');
            return { cache, emitter };
        });

        withStale.test('Serves the stale value while loading a fresh one', async ({ cache }) => {
            const loader = controlledLoader<string>();

            expect(await cache.get('key', loader.load)).to.equal('stale');
            await loader.resolve(1, 'fresh');
        });

        withStale.test('Serves the fresh value once loaded', async ({ cache, emitter }) => {
            const written = once(emitter, 'cache:written');
            await cache.get('key', async () => 'fresh');
            await written;

            expect(await cache.get('key', async () => 'unused')).to.equal('fresh');
        });

        withInstances.test('Reports a failed refresh', async ({ baseline, config, instance }) => {
            const failure = new Error('Database is down');
            const reported = pDefer<Error>();
            const cache = instance(
                baseline
                    .replaceBinding(staleWhileRevalidateBinding({ graceMs: 120_000 }))
                    .replaceBinding(
                        config({
                            onLoadError: error => {
                                reported.resolve(error);
                            },
                        })
                    )
            );
            await cache.get('key', async () => 'stale');
            await cache.expire('key');

            await cache.get('key', async () => {
                throw failure;
            });

            expect(await reported.promise).to.have.property('cause', failure);
        });

        withStale.test('Serves the stale value when loading fails', async ({ cache }) => {
            expect(
                await cache.get('key', async () => {
                    throw new Error('Database is down');
                })
            ).to.equal('stale');
        });
    });

    suite('lease-cache', () => {
        const withLease = withInstances.beforeEach(({ baseline }) => ({
            leased: baseline.replaceBinding(leaseCacheTierBinding(lease)),
        }));

        withInstances.test(
            'Shares a load that is not cached between the reads waiting for it',
            async ({ baseline, connection, instance, prefix }) => {
                // Another instance holds the lease, and never fills it
                await connection.set([prefix, '{key}', 'lease'].join(':'), 'token', 'PX', 60_000);
                const cache = instance(
                    baseline.replaceBinding(leaseCacheTierBinding({ ...lease, waitMs: 0 }))
                );
                const loader = controlledLoader<{ id: number }>();

                const reads = Array.from({ length: 10 }, async () => cache.get('key', loader.load));
                await loader.called(1);
                // Started once the first load was running, which it can't tell from an outdated one
                const later = cache.get('key', loader.load);
                await loader.resolve(1, { id: 1 });
                await loader.resolve(2, { id: 2 });

                const values = await Promise.all(reads);
                expect(values).to.deep.equal(Array.from({ length: 10 }, () => ({ id: 1 })));
                expect(new Set(values)).to.have.property('size', 10);
                expect(await later).to.deep.equal({ id: 2 });
                expect(loader.calls()).to.equal(2);
            }
        );

        withLease.test(
            'Loads a key missed by every instance once',
            async ({ baseline, instance, leased }) => {
                const waiting = pDefer();
                const [first, second] = [
                    instance(leased),
                    instance(
                        baseline.replaceBinding(
                            leaseCacheTierBinding({
                                ...lease,
                                onWait: () => {
                                    waiting.resolve();
                                },
                            })
                        )
                    ),
                ];
                const loader = controlledLoader<string>();

                const fromFirst = first.get('key', loader.load);
                await loader.called(1);
                const fromSecond = second.get('key', loader.load);
                await waiting.promise;
                await loader.resolve(1, 'value');

                expect(await Promise.all([fromFirst, fromSecond])).to.deep.equal([
                    'value',
                    'value',
                ]);
                expect(loader.calls()).to.equal(1);
            }
        );

        withLease.test(
            'Lets a waiting instance load when the holder fails',
            async ({ baseline, instance, leased }) => {
                const waiting = pDefer();
                const [first, second] = [
                    instance(leased),
                    instance(
                        baseline.replaceBinding(
                            leaseCacheTierBinding({
                                ...lease,
                                onWait: () => {
                                    waiting.resolve();
                                },
                            })
                        )
                    ),
                ];
                const loader = controlledLoader<string>();

                const firstFails = expect(first.get('key', loader.load)).to.be.rejected;
                await loader.called(1);
                const fromSecond = second.get('key', loader.load);
                await waiting.promise;
                await loader.reject(1, new Error('Database is down'));
                await loader.resolve(2, 'value');

                await firstFails;
                expect(await fromSecond).to.equal('value');
            }
        );

        withLease.test(
            'Caches a value in lease-cache for the ttlMs computed from it',
            async ({ connection, instance, leased, prefix }) => {
                await instance(leased).get('key', async (): Promise<string | null> => null, {
                    ttlMs: value => (value === null ? 5000 : 30_000),
                });

                // The key lease-cache stores `key` under, inside its hash tag
                const valueKey = [prefix, '{key}', 'value'].join(':');
                expect(await connection.pttl(valueKey)).to.be.within(1, 5000);
            }
        );

        withLease.test(
            'Never caches a load that finishes after an invalidation',
            async ({ instance, leased }) => {
                const cache = instance(leased);
                const loader = controlledLoader<string>();

                // A read misses, and starts loading the row as it was before an update
                const outdated = cache.get('key', loader.load);
                await loader.called(1);
                // The row is updated, and the key invalidated
                await cache.invalidate('key');
                // The slow load finishes, with the row as it was
                await loader.resolve(1, 'old');
                expect(await outdated).to.equal('old');

                expect(await cache.get('key', async () => 'new')).to.equal('new');
            }
        );

        withLease.test(
            'Never keeps a load that finishes after an invalidation in memory',
            async ({ instance, leased }) => {
                const cache = instance(leased.replaceBinding(memoryTierBinding({ maxItems: 100 })));
                const loader = controlledLoader<string>();

                const outdated = cache.get('key', loader.load);
                await loader.called(1);
                await cache.invalidate('key');
                await loader.resolve(1, 'old');
                await outdated;

                expect(await cache.get('key', async () => 'new')).to.equal('new');
            }
        );

        withLease.test(
            'Never keeps what it read just before its own invalidation in memory',
            async ({ instance, leased }) => {
                await instance(leased).get('key', async () => 'old');
                const cache = instance(leased.replaceBinding(memoryTierBinding({ maxItems: 100 })));

                const outdated = cache.get('key', async () => 'unused');
                // Lets the read send its command first. Valkey can't answer yet, as no I/O runs in between.
                for (let turn = 0; turn < 40; turn++) {
                    await Promise.resolve();
                }
                // Both answers then arrive together
                await cache.invalidate('key');
                expect(await outdated).to.equal('old');

                expect(await cache.get('key', async () => 'new')).to.equal('new');
            }
        );

        withInstances.test(
            'Never keeps a stale value in memory, with staleMs',
            async ({ baseline, instance }) => {
                const kept = baseline
                    .replaceBinding(leaseCacheTierBinding({ ...lease, staleMs: 60_000 }))
                    .replaceBinding(memoryTierBinding({ maxItems: 100 }));
                const [first, second] = [instance(kept), instance(kept)];
                await first.get('key', async () => 'stale');
                await first.invalidate('key');
                const loader = controlledLoader<string>();
                const fromFirst = first.get('key', loader.load);
                await loader.called(1);
                expect(await second.get('key', loader.load)).to.equal('stale');

                await loader.resolve(1, 'fresh');
                await fromFirst;

                expect(await second.get('key', async () => 'unused')).to.equal('fresh');
            }
        );

        withInstances.test(
            'Serves the old value to instances waiting on a load after an expiry, with staleMs',
            async ({ baseline, instance }) => {
                // No memory tier: the stale value comes from lease-cache
                const kept = baseline.replaceBinding(
                    leaseCacheTierBinding({ ...lease, staleMs: 60_000 })
                );
                const [first, second] = [instance(kept), instance(kept)];
                await first.get('key', async () => 'stale');
                await first.expire('key');
                const loader = controlledLoader<string>();

                const fromFirst = first.get('key', loader.load);
                await loader.called(1);

                expect(await second.get('key', loader.load)).to.equal('stale');
                await loader.resolve(1, 'fresh');
                expect(await fromFirst).to.equal('fresh');
            }
        );

        withInstances.test(
            "Caches a load that finishes after an invalidation, with BentoCache's own tier",
            async ({ instance }) => {
                const cache = instance();
                const loader = controlledLoader<string>();

                const outdated = cache.get('key', loader.load);
                await loader.called(1);
                await cache.invalidate('key');
                await loader.resolve(1, 'old');
                await outdated;

                // The race lease-cache closes: the old row stays cached until it expires
                expect(await cache.get('key', async () => 'new')).to.equal('old');
            }
        );

        withLease.test(
            'Refreshes a stale value on one instance at a time',
            async ({ baseline, config, instance, leased }) => {
                const emitter = cacheEvents();
                const waiting = pDefer();
                // Lease-cache keeps no stale values, so stale-while-revalidate serves them from memory
                const stale = (module: typeof baseline): typeof baseline =>
                    module
                        .replaceBinding(memoryTierBinding({ maxItems: 100 }))
                        .replaceBinding(staleWhileRevalidateBinding({ graceMs: 120_000 }));
                const [first, second] = [
                    instance(stale(leased)),
                    instance(
                        stale(baseline)
                            .replaceBinding(
                                leaseCacheTierBinding({
                                    ...lease,
                                    onWait: () => {
                                        waiting.resolve();
                                    },
                                })
                            )
                            .replaceBinding(config({ emitter }))
                    ),
                ];
                await first.get('key', async () => 'stale');
                await second.get('key', async () => 'unused');
                await Promise.all([first.expire('key'), second.expire('key')]);
                const loader = controlledLoader<string>();

                expect(await first.get('key', loader.load)).to.equal('stale');
                await loader.called(1);
                expect(await second.get('key', loader.load)).to.equal('stale');
                // The second instance's background refresh found the first's lease, and waits for its value
                await waiting.promise;
                const refreshed = once(emitter, 'cache:written');
                await loader.resolve(1, 'fresh');
                await refreshed;

                expect(loader.calls()).to.equal(1);
                expect(await second.get('key', async () => 'unused')).to.equal('fresh');
            }
        );
    });

    suite('Valkey unavailable', () => {
        const withDown = withInstances.beforeEach(({ baseline }) => {
            const down = unreachableValkey();
            return {
                down,
                offline: baseline.replaceBinding(bind(valkeyConnectionId).withInstance(down)),
            };
        });
        withDown.afterEach(({ down }) => {
            down.disconnect();
        });

        withDown.test(
            'Fails every read without a fallback, with lease-cache',
            async ({ instance, offline }) => {
                const cache = instance(offline.replaceBinding(leaseCacheTierBinding(lease)));

                await expect(cache.get('key', async () => 'value')).to.be.rejectedWith(
                    errors.E_FACTORY_ERROR
                );
            }
        );

        withDown.test(
            "Fails every read without a memory tier, with BentoCache's own tier",
            async ({ instance, offline }) => {
                await expect(instance(offline).get('key', async () => 'value')).to.be.rejectedWith(
                    errors.E_L2_CACHE_ERROR
                );
            }
        );

        withDown.test(
            "Reads past Valkey with a memory tier, with BentoCache's own tier",
            async ({ instance, offline }) => {
                const cache = instance(
                    offline.replaceBinding(memoryTierBinding({ maxItems: 100 }))
                );
                const loader = controlledLoader<string>();

                const first = cache.get('key', loader.load);
                await loader.resolve(1, 'value');
                await first;

                expect(await cache.get('key', loader.load)).to.equal('value');
                expect(loader.calls()).to.equal(1);
            }
        );

        suite('With a fallback', () => {
            const withFallback = withDown.beforeEach(({ offline }) => {
                const reported: unknown[] = [];
                return {
                    reported,
                    fallen: offline.replaceBinding(
                        leaseCacheTierBinding({
                            ...lease,
                            fallback: {
                                maxItems: 100,
                                ttlMs: 60_000,
                                onUnavailable: error => {
                                    reported.push(error);
                                },
                            },
                        })
                    ),
                };
            });

            withFallback.test('Keeps loaded values in memory', async ({ fallen, instance }) => {
                const cache = instance(fallen);
                await cache.get('key', async () => 'value');

                expect(await cache.get('key', async () => 'other')).to.equal('value');
            });

            withInstances.test(
                'Keeps a value loaded before Valkey went down, rather than load it again',
                async ({ baseline, instance }) => {
                    // Fails at once once disconnected, rather than queue commands until it reconnects
                    const failing = new Redis(valkeyUrl(1), { enableOfflineQueue: false });
                    await once(failing, 'ready');
                    const cache = instance(
                        baseline
                            .replaceBinding(bind(valkeyConnectionId).withInstance(failing))
                            .replaceBinding(
                                leaseCacheTierBinding({
                                    ...lease,
                                    fallback: { maxItems: 100, ttlMs: 60_000 },
                                })
                            )
                    );
                    const loader = controlledLoader<string>();

                    const read = cache.get('key', loader.load);
                    await loader.called(1);
                    const ended = once(failing, 'end');
                    failing.disconnect();
                    await ended;
                    await loader.resolve(1, 'value');

                    expect(await read).to.equal('value');
                    expect(loader.calls()).to.equal(1);
                }
            );

            withFallback.test(
                'Reports each Valkey error',
                async ({ fallen, instance, reported }) => {
                    await instance(fallen).get('key', async () => 'value');

                    expect(reported).to.have.length(1);
                }
            );

            withFallback.test(
                'Rejects with what the loader threw',
                async ({ fallen, instance }) => {
                    const failure = new Error('Database is down');

                    const error: unknown = await expect(
                        instance(fallen).get('key', async () => {
                            throw failure;
                        })
                    ).to.be.rejectedWith(errors.E_FACTORY_ERROR);

                    expect(error).to.have.property('cause', failure);
                }
            );

            withFallback.test(
                'Drops an invalidated value from memory, and rejects the invalidation',
                async ({ fallen, instance }) => {
                    const cache = instance(fallen);
                    await cache.get('key', async () => 'old');

                    await expect(cache.invalidate('key')).to.be.rejected;

                    expect(await cache.get('key', async () => 'new')).to.equal('new');
                }
            );
        });
    });

    suite('Circuit breaker', () => {
        const breakMs = 1000;
        const withBreaker = withInstances.beforeEach(({ baseline }) => {
            // The test sets the time, so a node reopens without waiting
            const clock = { time: 0 };
            const down = unreachableValkey();
            const breaker = circuitBreakerBinding({ breakMs, now: () => clock.time });
            return {
                clock,
                down,
                breaker,
                offline: baseline
                    .replaceBinding(bind(valkeyConnectionId).withInstance(down))
                    .replaceBinding(breaker),
            };
        });
        withBreaker.afterEach(({ down }) => {
            down.disconnect();
        });

        /**
         * Waits for a read that should fail.
         *
         * @param read - A read expected to fail
         * @returns What the failure was caused by
         */
        const causeOf = async (read: Promise<unknown>): Promise<unknown> => {
            const error: unknown = await expect(read).to.be.rejected;
            return (error as Error).cause;
        };

        withBreaker.test(
            "Fails reads at once while a node is skipped, with BentoCache's own tier",
            async ({ instance, offline }) => {
                const cache = instance(offline);

                expect(await causeOf(cache.get('key', async () => 'value'))).not.to.be.instanceOf(
                    ValkeyCircuitOpenError
                );
                expect(await causeOf(cache.get('key', async () => 'value'))).to.be.instanceOf(
                    ValkeyCircuitOpenError
                );
            }
        );

        withBreaker.test(
            'Fails reads at once while a node is skipped, with lease-cache',
            async ({ instance, offline }) => {
                const cache = instance(offline.replaceBinding(leaseCacheTierBinding(lease)));

                expect(await causeOf(cache.get('key', async () => 'value'))).not.to.be.instanceOf(
                    ValkeyCircuitOpenError
                );
                expect(await causeOf(cache.get('key', async () => 'value'))).to.be.instanceOf(
                    ValkeyCircuitOpenError
                );
            }
        );

        withBreaker.test(
            'Tries the node again once breakMs has passed',
            async ({ clock, instance, offline }) => {
                const cache = instance(offline);
                await expect(cache.get('key', async () => 'value')).to.be.rejected;

                clock.time = breakMs - 1;
                expect(await causeOf(cache.get('key', async () => 'value'))).to.be.instanceOf(
                    ValkeyCircuitOpenError
                );
                clock.time = breakMs;
                expect(await causeOf(cache.get('key', async () => 'value'))).not.to.be.instanceOf(
                    ValkeyCircuitOpenError
                );
            }
        );

        withBreaker.test(
            "Doesn't keep a node skipped longer for failures while it's skipped",
            async ({ clock, instance, offline }) => {
                const cache = instance(offline);
                await expect(cache.get('key', async () => 'value')).to.be.rejected;

                // Invalidations are still tried, and fail
                clock.time = breakMs / 2;
                await expect(cache.invalidate('key')).to.be.rejected;

                clock.time = breakMs;
                expect(await causeOf(cache.get('key', async () => 'value'))).not.to.be.instanceOf(
                    ValkeyCircuitOpenError
                );
            }
        );

        withBreaker.test(
            'Reads from the fallback at once while a node is skipped',
            async ({ instance, offline }) => {
                const reported: unknown[] = [];
                const cache = instance(
                    offline.replaceBinding(
                        leaseCacheTierBinding({
                            ...lease,
                            fallback: {
                                maxItems: 100,
                                ttlMs: 60_000,
                                onUnavailable: error => {
                                    reported.push(error);
                                },
                            },
                        })
                    )
                );

                await cache.get('key', async () => 'value');

                expect(await cache.get('key', async () => 'other')).to.equal('value');
                expect(reported[0]).not.to.be.instanceOf(ValkeyCircuitOpenError);
                expect(reported[1]).to.be.instanceOf(ValkeyCircuitOpenError);
            }
        );

        withBreaker.test(
            "Doesn't skip a node when the loader fails",
            async ({ baseline, breaker, instance }) => {
                const cache = instance(
                    baseline.replaceBinding(breaker).replaceBinding(leaseCacheTierBinding(lease))
                );
                await expect(
                    cache.get('key', async () => {
                        throw new Error('Database is down');
                    })
                ).to.be.rejectedWith(errors.E_FACTORY_ERROR);

                expect(await cache.get('key', async () => 'value')).to.equal('value');
            }
        );

        withBreaker.test(
            "Doesn't skip a node for an error that isn't Valkey's",
            async ({ baseline, breaker, instance }) => {
                const reported: unknown[] = [];
                const cache = instance(
                    baseline.replaceBinding(breaker).replaceBinding(
                        leaseCacheTierBinding({
                            ...lease,
                            fallback: {
                                maxItems: 100,
                                ttlMs: 60_000,
                                onUnavailable: error => {
                                    reported.push(error);
                                },
                            },
                        })
                    )
                );
                const failure = new TypeError('Not a number');

                expect(
                    await causeOf(
                        cache.get('key', async () => 'value', {
                            ttlMs: () => {
                                throw failure;
                            },
                        })
                    )
                ).to.equal(failure);
                // An empty key, which lease-cache refuses
                await expect(cache.invalidate('')).to.be.rejected;
                await cache.get('other', async () => 'value');

                expect(reported).to.deep.equal([]);
            }
        );

        suite('Invalidations, tried while a node is skipped', () => {
            const withFailing = withBreaker.beforeEach(async ({ baseline, breaker }) => {
                // Fails at once once disconnected, rather than queue commands until it reconnects
                const failing = new Redis(valkeyUrl(1), { enableOfflineQueue: false });
                await once(failing, 'ready');
                return {
                    failing,
                    flaky: baseline
                        .replaceBinding(bind(valkeyConnectionId).withInstance(failing))
                        .replaceBinding(breaker),
                };
            });
            withFailing.afterEach(async ({ failing }) => {
                await failing.quit();
            });

            /**
             * Caches `old`, then fails a read while Valkey is away, so the node is skipped once it's back.
             *
             * @param cache - Cache on `failing`
             * @param failing - Its connection
             */
            const skipWhileBack = async (
                cache: ReadThroughCache,
                failing: Redis
            ): Promise<void> => {
                await cache.get('key', async () => 'old');
                const ended = once(failing, 'end');
                failing.disconnect();
                await ended;
                await expect(cache.get('key', async () => 'unused')).to.be.rejected;
                const ready = once(failing, 'ready');
                await failing.connect();
                await ready;
                expect(await causeOf(cache.get('key', async () => 'unused'))).to.be.instanceOf(
                    ValkeyCircuitOpenError
                );
            };

            withFailing.test(
                "Invalidates with BentoCache's own tier",
                async ({ clock, failing, flaky, instance }) => {
                    const cache = instance(flaky);
                    await skipWhileBack(cache, failing);

                    await cache.invalidate('key');

                    clock.time = breakMs;
                    expect(await cache.get('key', async () => 'new')).to.equal('new');
                }
            );

            withFailing.test(
                'Invalidates with lease-cache',
                async ({ clock, failing, flaky, instance }) => {
                    const cache = instance(flaky.replaceBinding(leaseCacheTierBinding(lease)));
                    await skipWhileBack(cache, failing);

                    await cache.invalidate('key');

                    clock.time = breakMs;
                    expect(await cache.get('key', async () => 'new')).to.equal('new');
                }
            );
        });
    });

    suite('resource', () => {
        // eslint-disable-next-line @typescript-eslint/consistent-type-definitions -- Only type aliases extend `Json`
        type User = { readonly id: number; readonly name: string };

        const withUsers = withInstances.beforeEach(({ instance }) => {
            const loads: number[] = [];
            const users: Resource<{ id: number }, User | null> = instance().resource({
                key: ({ id }) => `user:${id}`,
                load: async ({ id }) => {
                    loads.push(id);
                    return id > 0 ? { id, name: `User ${id}` } : null;
                },
                // Missing users are cached for less time
                ttlMs: (user, { id }) => (user === null ? id * -1000 : 30_000),
            });
            return { users, loads };
        });

        withUsers.test(
            'Reads by input, under the key derived from it',
            async ({ connection, prefix, users }) => {
                const user = users.get({ id: 1 });

                expectTypeOf(user).toEqualTypeOf<Promise<User | null>>();
                expect(await user).to.deep.equal({ id: 1, name: 'User 1' });
                expect(await connection.exists(`${prefix}:user:1`)).to.equal(1);
            }
        );

        withUsers.test(
            'Serves a cached input without loading it again',
            async ({ loads, users }) => {
                await users.get({ id: 1 });
                await users.get({ id: 2 });

                expect(await users.get({ id: 1 })).to.deep.equal({ id: 1, name: 'User 1' });
                expect(loads).to.deep.equal([1, 2]);
            }
        );

        withUsers.test(
            'Caches a value for the ttlMs computed from it and its input',
            async ({ connection, prefix, users }) => {
                await users.get({ id: -5 });
                await users.get({ id: 1 });

                expect(await connection.pttl(`${prefix}:user:-5`)).to.be.within(1, 5000);
                expect(await connection.pttl(`${prefix}:user:1`)).to.be.within(5001, 30_000);
            }
        );

        withInstances.test(
            'Caches a value for a fixed ttlMs',
            async ({ connection, instance, prefix }) => {
                const constant = instance().resource({
                    key: (name: string) => name,
                    load: async () => 'value',
                    ttlMs: 5000,
                });

                await constant.get('key');

                expect(await connection.pttl(`${prefix}:key`)).to.be.within(1, 5000);
            }
        );

        withInstances.test(
            "Caches a value for the cache's ttlMs by default",
            async ({ connection, instance, prefix }) => {
                const constant = instance().resource({
                    key: (name: string) => name,
                    load: async () => 'value',
                });

                await constant.get('key');

                expect(await connection.pttl(`${prefix}:key`)).to.be.within(30_001, 60_000);
            }
        );

        withUsers.test('Loads an invalidated input again', async ({ loads, users }) => {
            await users.get({ id: 1 });

            await users.invalidate({ id: 1 });
            await users.get({ id: 1 });

            expect(loads).to.deep.equal([1, 1]);
        });

        withUsers.test('Loads an expired input again', async ({ loads, users }) => {
            await users.get({ id: 1 });

            await users.expire({ id: 1 });
            await users.get({ id: 1 });

            expect(loads).to.deep.equal([1, 1]);
        });
    });

    suite('createReadThroughCache', () => {
        withInstances.test(
            'Invalidates on every shard, with invalidateEveryNode',
            async ({ connection, prefix }) => {
                const [first, second] = [new Redis(valkeyUrl(2)), new Redis(valkeyUrl(3))];
                const { cache, close } = createReadThroughCache({
                    connection,
                    prefix,
                    ttlMs: 60_000,
                    shards: [
                        { name: 'first', size: 1, connection: first },
                        { name: 'second', size: 1, connection: second },
                    ],
                    invalidateEveryNode: true,
                });
                // A copy on each node, as two node lists would leave
                await Promise.all([
                    first.set(`${prefix}:key`, 'old'),
                    second.set(`${prefix}:key`, 'old'),
                ]);

                await cache.invalidate('key');

                const left = await Promise.all([
                    first.exists(`${prefix}:key`),
                    second.exists(`${prefix}:key`),
                ]);
                await close();
                await Promise.all([first.quit(), second.quit()]);
                expect(left).to.deep.equal([0, 0]);
            }
        );

        withInstances.test(
            "Stores keys on the application's connection, and leaves it open",
            async ({ connection, prefix }) => {
                const { cache, close } = createReadThroughCache({
                    connection,
                    prefix,
                    ttlMs: 60_000,
                });
                await cache.get('key', async () => 'value');

                await close();

                expect(await connection.exists(`${prefix}:key`)).to.equal(1);
            }
        );

        withInstances.test('Keeps copies in memory', async ({ connection, prefix }) => {
            const { cache, close } = createReadThroughCache({
                connection,
                prefix,
                ttlMs: 60_000,
                memory: { maxItems: 100 },
            });
            await cache.get('key', async () => 'value');
            await connection.del(`${prefix}:key`);

            // Still in this instance's memory
            expect(await cache.get('key', async () => 'other')).to.equal('value');
            await close();
        });

        withInstances.test(
            'Skips only the node that failed, with circuitBreaker',
            async ({ connection, prefix }) => {
                const down = unreachableValkey();
                const shards = [
                    { name: 'up', size: 1, connection },
                    { name: 'down', size: 1, connection: down },
                ];
                const { cache, close } = createReadThroughCache({
                    connection,
                    prefix,
                    shards,
                    ttlMs: 60_000,
                    circuitBreaker: { breakMs: 60_000 },
                });
                const hash = createRendezvousHash(shards);
                const keys = Array.from({ length: 20 }, (_, i) => `key-${i}`);
                const onDown = keys.find(key => hash.get(key).name === 'down');
                const onUp = keys.find(key => hash.get(key).name === 'up');

                await expect(cache.get(String(onDown), async () => 'value')).to.be.rejected;
                const skipped: unknown = await expect(
                    cache.get(String(onDown), async () => 'value')
                ).to.be.rejected;
                const value = await cache.get(String(onUp), async () => 'value');

                await close();
                down.disconnect();
                expect((skipped as Error).cause).to.be.instanceOf(ValkeyCircuitOpenError);
                expect(value).to.equal('value');
                expect(await connection.exists(`${prefix}:${String(onUp)}`)).to.equal(1);
            }
        );

        for (const [change, message] of [
            ['invalidate', 'delete'],
            ['expire', 'expire'],
        ] as const) {
            withInstances.test(
                `Keeps no copy of what it read before an instance called ${change}()`,
                async ({ baseline, config, instance, prefix }) => {
                    // Valkey's answer to the next command is held back until the test lets it through
                    const slow = new Redis(valkeyUrl(1));
                    const answer: {
                        held?: DeferredPromise<void>;
                        arrived?: DeferredPromise<void>;
                    } = {};
                    const evaluate = slow.eval.bind(slow) as (
                        ...args: unknown[]
                    ) => Promise<unknown>;
                    Object.assign(slow, {
                        eval: async (...args: unknown[]) => {
                            const result = await evaluate(...args);
                            answer.arrived?.resolve();
                            await answer.held?.promise;
                            return result;
                        },
                    });
                    const emitter = cacheEvents();
                    const synced = baseline
                        .replaceBinding(leaseCacheTierBinding(lease))
                        .replaceBinding(syncedMemoryTierBinding({ maxItems: 100 }));
                    const writer = instance(synced);
                    const reader = instance(
                        synced
                            .replaceBinding(config({ emitter }))
                            .replaceBinding(bind(valkeyConnectionId).withInstance(slow))
                    );
                    await writer.get('key', async () => 'old');
                    // An instance subscribes once it is used
                    await reader.get('other', async () => 'unused');
                    await waitForSubscribers(`bentocache.notifications:${prefix}`, 2);

                    answer.held = pDefer();
                    answer.arrived = pDefer();
                    const read = reader.get('key', async () => 'unused');
                    await answer.arrived.promise;
                    const told = busMessage(emitter, message);
                    await writer[change]('key');
                    await told;
                    answer.held.resolve();

                    expect(await read).to.equal('old');
                    expect(await reader.get('key', async () => 'new')).to.equal('new');
                    await slow.quit();
                }
            );
        }

        withInstances.test('Combines every feature', async ({ connection, prefix }) => {
            const waiting = pDefer();
            const shards = [
                { name: 'first', size: 1, connection: new Redis(valkeyUrl(2)) },
                { name: 'second', size: 1, connection: new Redis(valkeyUrl(3)) },
            ];
            const create = (onWait?: () => void): ReturnType<typeof createReadThroughCache> =>
                createReadThroughCache({
                    connection,
                    shards,
                    prefix,
                    ttlMs: 60_000,
                    memory: { maxItems: 100, sync: true },
                    staleWhileRevalidate: { graceMs: 120_000 },
                    leases: { ...lease, ...(onWait && { onWait }) },
                });
            const [first, second] = [
                create(),
                create(() => {
                    waiting.resolve();
                }),
            ];
            const loader = controlledLoader<string>();

            // Leases: a key missed by both instances is loaded once
            const fromFirst = first.cache.get('key', loader.load);
            await loader.called(1);
            const fromSecond = second.cache.get('key', loader.load);
            await waiting.promise;
            await loader.resolve(1, 'value');
            expect(await Promise.all([fromFirst, fromSecond])).to.deep.equal(['value', 'value']);

            await Promise.all([first.close(), second.close()]);
            // Sharding: stored on one of the shards, never on the app's connection
            const stored = await Promise.all(
                shards.map(async shard => shard.connection.keys(`${prefix}:*`))
            );
            expect(stored.flat()).to.have.length(1);
            expect(await connection.keys(`${prefix}:*`)).to.deep.equal([]);
            await Promise.all(shards.map(async shard => shard.connection.quit()));
        });
    });

    suite('topology', () => {
        withInstances.test(
            "Stores keys on the application's connection, and leaves it open",
            async ({ baseline, connection, prefix }) => {
                const container = createContainer(baseline);
                await container.get(ReadThroughCache).get('key', async () => 'value');

                await container[Symbol.asyncDispose]();

                expect(await connection.exists(`${prefix}:key`)).to.equal(1);
            }
        );

        withInstances.test(
            "Spreads keys over the application's shards, and leaves them open",
            async ({ baseline, prefix }) => {
                // The app's connections, one per node, each bound as an element of the shard list
                const [first, second] = [new Redis(valkeyUrl(2)), new Redis(valkeyUrl(3))];
                const container = createContainer(
                    baseline
                        .replaceBinding(shardedTopologyBinding)
                        .addBinding(
                            bind(valkeyShardId).withInstance({
                                name: 'first',
                                size: 1,
                                connection: first,
                            })
                        )
                        .addBinding(
                            bind(valkeyShardId).withInstance({
                                name: 'second',
                                size: 1,
                                connection: second,
                            })
                        )
                );
                const keys = Array.from({ length: 20 }, (_, i) => `key-${i}`);
                await Promise.all(
                    keys.map(async key =>
                        container.get(ReadThroughCache).get(key, async () => 'value')
                    )
                );

                await container[Symbol.asyncDispose]();

                const stored = await Promise.all([
                    first.keys(`${prefix}:*`),
                    second.keys(`${prefix}:*`),
                ]);
                await Promise.all([first.quit(), second.quit()]);
                expect(stored.map(shardKeys => shardKeys.length > 0)).to.deep.equal([true, true]);
                expect(stored.flat()).to.have.length(keys.length);
            }
        );

        // A topology that can change can't come from a binding, so the app creates it, and resizes it
        const withTopology = withInstances.beforeEach(() => ({
            topology: new ResizableValkeyTopology(valkeyNodes(2)),
        }));

        withTopology.afterEach(async ({ topology }) => {
            await topology.close();
        });

        suite('A change to the nodes, rolling out', () => {
            /**
             * Halfway through adding a third node: one instance still has the old list, with the node added at size
             * `0` as the rule says, while another already gives it its size.
             */
            const withRollout = withInstances.beforeEach(({ baseline }) => {
                const opened: ResizableValkeyTopology[] = [];
                const open = (nodes: ValkeyNode[], options: TopologyOptions) => {
                    const topology = new ResizableValkeyTopology(nodes, options);
                    opened.push(topology);
                    return baseline.replaceBinding(bind(valkeyTopologyId).withInstance(topology));
                };
                const [first, second, third] = valkeyNodes(3) as [
                    ValkeyNode,
                    ValkeyNode,
                    ValkeyNode,
                ];
                const rollout = (options: TopologyOptions) => ({
                    old: open([first, second, { ...third, size: 0 }], options),
                    updated: open([first, second, third], options),
                });
                // A key the third node holds, once the change is done
                const after = createRendezvousHash(valkeyNodes(3));
                const key = Array.from({ length: 100 }, (_, i) => `key-${i}`).find(
                    candidate => after.get(candidate).name === third.name
                )!;
                return { opened, rollout, key };
            });
            withRollout.afterEach(async ({ opened }) => {
                await Promise.all(opened.map(async topology => topology.close()));
            });

            withRollout.test(
                'Serves an invalidated value from the node the invalidation missed, by default',
                async ({ instance, key, rollout }) => {
                    const { old, updated } = rollout({});
                    const [writer, reader] = [instance(old), instance(updated)];
                    await reader.get(key, async () => 'old');

                    await writer.invalidate(key);

                    // The writer only knew the key's old node, so the reader's copy outlived the invalidation
                    expect(await reader.get(key, async () => 'new')).to.equal('old');
                }
            );

            withRollout.test(
                'Invalidates on every node, with invalidateEveryNode',
                async ({ instance, key, rollout }) => {
                    const { old, updated } = rollout({ invalidateEveryNode: true });
                    const [writer, reader] = [instance(old), instance(updated)];
                    await reader.get(key, async () => 'old');

                    await writer.invalidate(key);

                    expect(await reader.get(key, async () => 'new')).to.equal('new');
                }
            );

            withRollout.test(
                'Expires on every node, with invalidateEveryNode',
                async ({ instance, key, rollout }) => {
                    const { old, updated } = rollout({ invalidateEveryNode: true });
                    const [writer, reader] = [instance(old), instance(updated)];
                    await reader.get(key, async () => 'old');

                    await writer.expire(key);

                    expect(await reader.get(key, async () => 'new')).to.equal('new');
                }
            );

            withRollout.test(
                'Invalidates on every node with lease-cache, with invalidateEveryNode',
                async ({ instance, key, rollout }) => {
                    const { old, updated } = rollout({ invalidateEveryNode: true });
                    const leased = leaseCacheTierBinding(lease);
                    const [writer, reader] = [
                        instance(old.replaceBinding(leased)),
                        instance(updated.replaceBinding(leased)),
                    ];
                    await reader.get(key, async () => 'old');

                    await writer.invalidate(key);

                    expect(await reader.get(key, async () => 'new')).to.equal('new');
                }
            );
        });

        withTopology.test(
            'Only loads keys again whose node changed when resized',
            async ({ baseline, instance, topology }) => {
                const cache = instance(
                    baseline.replaceBinding(bind(valkeyTopologyId).withInstance(topology))
                );
                const keys = Array.from({ length: 50 }, (_, i) => `key-${i}`);
                await Promise.all(keys.map(async key => cache.get(key, async () => 'value')));

                await topology.resize(valkeyNodes(3));
                let loads = 0;
                await Promise.all(
                    keys.map(async key =>
                        cache.get(key, async () => {
                            loads++;
                            return 'value';
                        })
                    )
                );

                const [before, after] = [
                    createRendezvousHash(valkeyNodes(2)),
                    createRendezvousHash(valkeyNodes(3)),
                ];
                const moved = keys.filter(key => before.get(key).name !== after.get(key).name);
                expect(loads).to.equal(moved.length);
            }
        );
    });
});
