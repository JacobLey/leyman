import type { Cluster } from 'ioredis';
import type { Redis as Valkey } from 'iovalkey';
import type { Json, LeaseCacheConnection, LeaseCacheOptions, ReadResult } from 'lease-cache';
import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { expectTypeOf } from 'expect-type';
import { Redis } from 'ioredis';
import pDefer from 'p-defer';
import { expect } from '@leyman/expect';
import {
    LeaseCache,
    LeaseCacheDurationError,
    LeaseCacheEntryError,
    LeaseCacheError,
    LeaseCacheKeyError,
    LeaseCachePrefixError,
    LeaseCacheUnavailableError,
    LeaseCacheValueError,
} from 'lease-cache';
import { before, suite, test } from 'mocha-chain';
import { clients } from '#test/helpers/clients.js';
import { controlledLoader } from '#test/helpers/loader.js';
import { faultyProxy } from '#test/helpers/proxy.js';

suite('LeaseCache', () => {
    test('Accepts ioredis and iovalkey connections', () => {
        expectTypeOf<Redis>().toExtend<LeaseCacheConnection>();
        expectTypeOf<Cluster>().toExtend<LeaseCacheConnection>();
        expectTypeOf<Valkey>().toExtend<LeaseCacheConnection>();
    });

    suite('durations', () => {
        const options: LeaseCacheOptions = {
            connection: { eval: async () => null },
            prefix: 'unused',
            ttlMs: 1000,
            leaseMs: 1000,
            pollMs: 10,
            waitMs: 1000,
        };

        for (const option of ['ttlMs', 'leaseMs', 'pollMs'] as const) {
            test(`Rejects a ${option} that isn't above 0`, () => {
                expect(() => new LeaseCache({ ...options, [option]: 0 }))
                    .to.throw(
                        LeaseCacheDurationError,
                        `Invalid ${option}: 0. It must be a finite number above 0.`
                    )
                    .that.includes({ name: 'LeaseCacheDurationError', value: 0, option });
            });
        }

        for (const option of ['waitMs', 'staleMs'] as const) {
            test(`Rejects a negative ${option}`, () => {
                expect(() => new LeaseCache({ ...options, [option]: -1 })).to.throw(
                    LeaseCacheDurationError,
                    `Invalid ${option}: -1. It must be a finite number of at least 0.`
                );
            });
        }

        test('Rejects a duration that is not a number', () => {
            expect(() => new LeaseCache({ ...options, pollMs: Number.NaN })).to.throw(
                LeaseCacheDurationError,
                'Invalid pollMs: NaN. It must be a finite number above 0.'
            );
        });

        for (const [option, maximum] of [
            ['ttlMs', Number.MAX_SAFE_INTEGER],
            ['leaseMs', Number.MAX_SAFE_INTEGER],
            ['waitMs', Number.MAX_SAFE_INTEGER],
            ['staleMs', Number.MAX_SAFE_INTEGER],
            // The longest a timer can wait
            ['pollMs', 2 ** 31 - 1],
        ] as const) {
            test(`Rejects a ${option} that is too long`, () => {
                expect(() => new LeaseCache({ ...options, [option]: maximum })).to.not.throw();
                expect(() => new LeaseCache({ ...options, [option]: maximum + 1 })).to.throw(
                    LeaseCacheDurationError,
                    `Invalid ${option}: ${maximum + 1}. It must be at most ${maximum}.`
                );
            });
        }

        test('Rejects a duration without end', () => {
            expect(() => new LeaseCache({ ...options, ttlMs: Infinity })).to.throw(
                LeaseCacheDurationError,
                'Invalid ttlMs: Infinity. It must be a finite number above 0.'
            );
        });

        test('Throws errors that share a base class', () => {
            expect(() => new LeaseCache({ ...options, ttlMs: 0 })).to.throw(LeaseCacheError);
        });
    });

    suite('keys', () => {
        const scripts: unknown[][] = [];
        const options: LeaseCacheOptions = {
            // Every key is cached
            connection: {
                eval: async (...args) => {
                    scripts.push(args);
                    return ['hit', '"value"', 1000];
                },
            },
            prefix: 'unused',
            ttlMs: 1000,
            leaseMs: 1000,
            pollMs: 10,
            waitMs: 1000,
        };

        test('Rejects a prefix with "{", which would change the hash tag', () => {
            expect(() => new LeaseCache({ ...options, prefix: 'users{v2}' }))
                .to.throw(LeaseCachePrefixError, 'Invalid prefix "users{v2}"')
                .that.includes({ name: 'LeaseCachePrefixError', prefix: 'users{v2}' });
        });

        for (const key of ['', '}id']) {
            test(`Rejects ${JSON.stringify(key)}, whose hash tag would be empty`, async () => {
                scripts.length = 0;
                const cache = new LeaseCache(options);

                const error: unknown = await expect(
                    cache.get(key, async () => 'value')
                ).to.be.rejectedWith(LeaseCacheKeyError, `Invalid key ${JSON.stringify(key)}`);
                expect(error).to.include({ name: 'LeaseCacheKeyError', key });
                await expect(cache.invalidate(key)).to.be.rejectedWith(LeaseCacheKeyError);
                expect(scripts).to.deep.equal([]);
            });
        }

        test('Accepts braces anywhere else, tagging every key up to its first "}"', async () => {
            scripts.length = 0;
            const cache = new LeaseCache({ ...options, prefix: 'users}' });

            expect(await cache.get('{a}b}', async () => 'value')).to.equal('value');
            expect(scripts[0]!.slice(1, 5)).to.deep.equal([
                3,
                'users}:{{a}b}}:value',
                'users}:{{a}b}}:lease',
                'users}:{{a}b}}:stale',
            ]);
        });
    });

    suite('Valkey unavailable', () => {
        const down = new Error('Connection is closed');
        /**
         * A connection that answers with `answers` in turn, then fails every command, as Valkey going down would.
         *
         * @param answers - What each command before the failure returns
         * @returns Connection
         */
        const failing = (...answers: unknown[]): LeaseCacheConnection => {
            let calls = 0;
            return {
                eval: async () => {
                    if (calls === answers.length) {
                        throw down;
                    }
                    const answer = answers[calls];
                    calls++;
                    return answer;
                },
            };
        };
        const options = {
            prefix: 'unused',
            ttlMs: 1000,
            leaseMs: 1000,
            pollMs: 10,
            waitMs: 1000,
        };

        test('Rejects by default', async () => {
            const cache = new LeaseCache({ ...options, connection: failing() });

            const error: unknown = await expect(
                cache.get('key', async () => 'value')
            ).to.be.rejectedWith(LeaseCacheUnavailableError, 'Valkey failed for key "key"');
            expect(error).to.include({
                name: 'LeaseCacheUnavailableError',
                key: 'key',
                cause: down,
            });
        });

        test('Loads without caching, with onUnavailable', async () => {
            const reported: [unknown, string][] = [];
            const cache = new LeaseCache({
                ...options,
                connection: failing(),
                onUnavailable: (error, key) => {
                    reported.push([error, key]);
                },
            });

            expect(await cache.read('key', async () => 'value')).to.deep.equal({
                value: 'value',
                source: 'unavailable',
                ttlMs: 0,
            });
            expect(reported).to.have.lengthOf(1);
            const [[error, key]] = reported as [[unknown, string]];
            expect(error).to.be.an.instanceOf(LeaseCacheUnavailableError);
            expect(error).to.include({ cause: down });
            expect(key).to.equal('key');
        });

        test('Keeps what was loaded when Valkey fails after the load', async () => {
            let loads = 0;
            const cache = new LeaseCache({
                ...options,
                // Takes the lease, then fails to fill
                connection: failing(['lease']),
                onUnavailable: () => {},
            });

            const read = await cache.read('key', async () => {
                loads++;
                return 'value';
            });

            expect(read).to.include({ value: 'value', source: 'unavailable' });
            expect(loads).to.equal(1);
        });

        test('Rejects with what the loader threw, not the failed release', async () => {
            const failure = new Error('Database is down');
            // Takes the lease, then fails to free it
            const cache = new LeaseCache({ ...options, connection: failing(['lease']) });

            await expect(
                cache.get('key', async () => {
                    throw failure;
                })
            ).to.be.rejectedWith(failure);
        });

        test('Reports a failed release, with onUnavailable', async () => {
            const reported: unknown[] = [];
            const cache = new LeaseCache({
                ...options,
                connection: failing(['lease']),
                onUnavailable: error => {
                    reported.push(error);
                },
            });

            await expect(
                cache.get('key', async () => {
                    throw new Error('Database is down');
                })
            ).to.be.rejected;
            expect(reported).to.have.lengthOf(1);
            expect(reported[0]).to.be.an.instanceOf(LeaseCacheUnavailableError);
        });

        test("Rejects with what ttlMs threw, as Valkey didn't fail", async () => {
            const failure = new TypeError('Not a number');
            const reported: unknown[] = [];
            // Takes the lease, then frees it
            const cache = new LeaseCache({
                ...options,
                connection: failing(['lease'], 0),
                onUnavailable: error => {
                    reported.push(error);
                },
            });

            await expect(
                cache.get('key', async () => 'value', {
                    ttlMs: () => {
                        throw failure;
                    },
                })
            ).to.be.rejectedWith(failure);
            expect(reported).to.deep.equal([]);
        });

        test("Rejects with what onWait threw, as Valkey didn't fail", async () => {
            const failure = new Error('Metrics are down');
            const reported: unknown[] = [];
            // Finds another reader loading
            const cache = new LeaseCache({
                ...options,
                connection: failing(['wait', null]),
                onWait: () => {
                    throw failure;
                },
                onUnavailable: error => {
                    reported.push(error);
                },
            });

            await expect(cache.get('key', async () => 'value')).to.be.rejectedWith(failure);
            expect(reported).to.deep.equal([]);
        });

        test('Rejects an invalidation, even with onUnavailable', async () => {
            const cache = new LeaseCache({
                ...options,
                connection: failing(),
                onUnavailable: () => {},
            });

            await expect(cache.invalidate('key')).to.be.rejectedWith(LeaseCacheUnavailableError);
        });
    });

    suite('Reads of one key in one instance', () => {
        /**
         * A connection that answers each command with what `answer` returns for it.
         *
         * @param answer - Given the command's number, from 1
         * @returns Connection, and how many commands were sent
         */
        const answering = (
            answer: (call: number) => unknown
        ): { connection: LeaseCacheConnection; calls: () => number } => {
            let calls = 0;
            return {
                connection: {
                    eval: async () => {
                        calls++;
                        return answer(calls);
                    },
                },
                calls: () => calls,
            };
        };
        const options = { prefix: 'unused', ttlMs: 1000, leaseMs: 1000, pollMs: 1, waitMs: 60_000 };

        test('Stop waiting after waitMs, however long pollMs is', async () => {
            const { connection } = answering(() => ['wait', null]);
            const cache = new LeaseCache({ ...options, connection, pollMs: 60_000, waitMs: 20 });

            const read = await cache.read('key', async () => 'value');

            expect(read).to.include({ source: 'timeout' });
        });

        test('Share the checks they wait for', async () => {
            // Every read finds the lease taken, then the next check finds the value
            const { connection, calls } = answering(call =>
                call <= 10 ? ['wait', null] : ['hit', '{"id":1}', 1000]
            );
            const cache = new LeaseCache({ ...options, connection });
            const load = async (): Promise<{ id: number }> => ({ id: 2 });

            const reads = await Promise.all(
                Array.from({ length: 10 }, async () => cache.get('key', load))
            );

            expect(reads).to.deep.equal(Array.from({ length: 10 }, () => ({ id: 1 })));
            expect(calls()).to.equal(11);
            expect(new Set(reads)).to.have.property('size', 10);
        });

        test('Do not take a check sent before they started', async () => {
            const sent = pDefer();
            const check = pDefer<unknown>();
            const { connection } = answering(async call => {
                switch (call) {
                    case 2: {
                        // The first read's check, answered late
                        sent.resolve();
                        return check.promise;
                    }
                    case 4: {
                        return ['hit', '"new"', 1000];
                    }
                    default: {
                        return ['wait', null];
                    }
                }
            });
            const cache = new LeaseCache({ ...options, connection });
            const load = async (): Promise<string> => 'loaded';

            const first = cache.get('key', load);
            await sent.promise;
            const second = await cache.get('key', load);
            check.resolve(['hit', '"old"', 1000]);

            expect(await first).to.equal('old');
            expect(second).to.equal('new');
        });

        test('Check in time for the read that has waited longest', async () => {
            const late = pDefer<unknown>();
            const { connection, calls } = answering(async call =>
                call === 1 ? late.promise : ['wait', null]
            );
            const cache = new LeaseCache({ ...options, connection, pollMs: 100, waitMs: 100 });
            const load = async (): Promise<string> => 'loaded';

            const first = cache.read('key', load);
            await delay(5);
            const second = cache.read('key', load);
            await delay(5);
            late.resolve(['wait', null]);

            expect(await first).to.include({ source: 'timeout' });
            expect(await second).to.include({ source: 'timeout' });
            // One each to start with, then the second's, which would be too late for the first, and the first's own
            expect(calls()).to.be.at.least(4);
        });

        test('Share a load once they waited waitMs', async () => {
            const { connection } = answering(() => ['wait', null]);
            const cache = new LeaseCache({ ...options, connection, waitMs: 0 });
            const loader = controlledLoader<{ id: number }>();

            const reads = Promise.all(
                Array.from({ length: 10 }, async () => cache.read('key', loader.load))
            );
            await loader.resolve(1, { id: 1 });

            const results = await reads;
            const values = results.map(({ value, source }) => {
                expect(source).to.equal('timeout');
                return value;
            });
            expect(values).to.deep.equal(Array.from({ length: 10 }, () => ({ id: 1 })));
            expect(loader.calls()).to.equal(1);
            expect(new Set(values)).to.have.property('size', 10);
        });

        test('Do not share a load that started before they did', async () => {
            const { connection } = answering(() => ['wait', null]);
            const cache = new LeaseCache({ ...options, connection, waitMs: 0 });
            const loader = controlledLoader<string>();

            const first = cache.get('key', loader.load);
            await loader.called(1);
            const second = cache.get('key', loader.load);
            await loader.resolve(2, 'new');
            await loader.resolve(1, 'old');

            expect(await first).to.equal('old');
            expect(await second).to.equal('new');
        });
    });

    // Inspects what the cache stored, whichever client the cache uses
    const withValkey = before(() => ({ valkey: new Redis('redis://valkey:6379/5') }));
    withValkey.after(async ({ valkey }) => {
        await valkey.quit();
    });

    withValkey.test(
        'Loads when the connection drops before the reply that gives it the lease',
        async () => {
            const proxy = await faultyProxy();
            const dropped = new Redis({ host: '127.0.0.1', port: proxy.port, db: 5 });
            try {
                await dropped.ping();
                const cache = new LeaseCache({
                    connection: dropped,
                    prefix: `test-${randomUUID()}`,
                    ttlMs: 60_000,
                    leaseMs: 60_000,
                    pollMs: 1,
                    // Finding the lease taken would load as a `timeout`
                    waitMs: 0,
                });

                proxy.dropNextReply();
                const read = await cache.read('key', async () => 'value');

                expect(proxy.dropped()).to.equal(1);
                expect(read).to.include({ value: 'value', source: 'filled' });
            } finally {
                dropped.disconnect();
                await proxy.close();
            }
        }
    );

    for (const { name, connect } of clients) {
        suite(name, () => {
            const withClient = withValkey.before(async () => ({ client: await connect() }));
            withClient.after(async ({ client }) => {
                await client.close();
            });

            test('Loads without Valkey once it stops answering, with the options the README shows', async () => {
                const proxy = await faultyProxy();
                const { connection, close } = await connect({
                    host: '127.0.0.1',
                    port: proxy.port,
                    limitMs: 500,
                });
                try {
                    const cache = new LeaseCache({
                        connection,
                        prefix: `test-${randomUUID()}`,
                        ttlMs: 60_000,
                        leaseMs: 60_000,
                        pollMs: 1,
                        waitMs: 60_000,
                        onUnavailable: () => {},
                    });
                    await cache.invalidate('key');

                    proxy.silence();
                    const read = await cache.read('key', async () => 'value');

                    expect(read).to.include({ value: 'value', source: 'unavailable' });
                } finally {
                    await close();
                    await proxy.close();
                }
            });

            const withConnection = withClient.beforeEach(({ client: { connection } }) => {
                // Tests share the server, so each uses its own prefix rather than clearing it
                const prefix = `test-${randomUUID()}`;
                /**
                 * Each cache stands in for a separate process (e.g. a pod), sharing only Valkey with the others.
                 *
                 * @param options - Options to change from the defaults, which never run out during a test
                 * @returns Cache
                 */
                const instance = (options: Partial<LeaseCacheOptions> = {}): LeaseCache =>
                    new LeaseCache({
                        connection,
                        prefix,
                        ttlMs: 60_000,
                        leaseMs: 60_000,
                        pollMs: 1,
                        waitMs: 60_000,
                        ...options,
                    });
                return { prefix, connection, instance };
            });

            suite('get', () => {
                withConnection.test('Loads a missing key', async ({ instance }) => {
                    const value = instance().get('key', async () => ({ id: 1 }));

                    expectTypeOf(value).toEqualTypeOf<Promise<{ id: number }>>();
                    expect(await value).to.deep.equal({ id: 1 });
                });

                withConnection.test(
                    'Serves a cached key without loading it again',
                    async ({ instance }) => {
                        const cache = instance();
                        await cache.get('key', async () => 'value');

                        expect(await cache.get('key', async () => 'other')).to.equal('value');
                    }
                );

                withConnection.test(
                    'Caches null, so a missing row is not looked up again',
                    async ({ instance }) => {
                        const cache = instance();
                        await cache.get('key', async () => null);

                        expect(await cache.get('key', async () => 'value')).to.equal(null);
                    }
                );

                withConnection.test(
                    'Caches values for ttlMs',
                    async ({ instance, prefix, valkey }) => {
                        await instance({ ttlMs: 30_000 }).get('key', async () => 'value');

                        // The key `key`, inside its hash tag
                        const valueKey = [prefix, '{key}', 'value'].join(':');
                        expect(await valkey.pttl(valueKey)).to.be.within(1, 30_000);
                    }
                );

                withConnection.test(
                    'Caches a value for the ttlMs given to get',
                    async ({ instance, prefix, valkey }) => {
                        await instance({ ttlMs: 60_000 }).get('key', async () => 'value', {
                            ttlMs: 5000,
                        });

                        const valueKey = [prefix, '{key}', 'value'].join(':');
                        expect(await valkey.pttl(valueKey)).to.be.within(1, 5000);
                    }
                );

                withConnection.test(
                    'Caches a value for the ttlMs computed from it',
                    async ({ instance, prefix, valkey }) => {
                        const cache = instance({ ttlMs: 60_000 });
                        const ttlMs = (value: string | null): number =>
                            value === null ? 5000 : 30_000;
                        await cache.get('missing', async () => null, { ttlMs });
                        await cache.get('found', async () => 'value', { ttlMs });

                        expect(
                            await valkey.pttl([prefix, '{missing}', 'value'].join(':'))
                        ).to.be.within(1, 5000);
                        expect(
                            await valkey.pttl([prefix, '{found}', 'value'].join(':'))
                        ).to.be.within(5001, 30_000);
                    }
                );

                withConnection.test(
                    'Rounds a ttlMs up to a whole millisecond',
                    async ({ instance, prefix, valkey }) => {
                        await instance().get('key', async () => 'value', { ttlMs: () => 1500.5 });

                        const valueKey = [prefix, '{key}', 'value'].join(':');
                        expect(await valkey.pttl(valueKey)).to.be.within(1, 1501);
                    }
                );

                withConnection.test(
                    'Rejects a computed ttlMs that is not above 0, freeing the lease',
                    async ({ instance }) => {
                        const cache = instance();
                        await expect(
                            cache.get('key', async () => 'value', { ttlMs: () => 0 })
                        ).to.be.rejectedWith(LeaseCacheDurationError, 'Invalid ttlMs: 0.');

                        // Loads right away, rather than wait on the lease for waitMs
                        expect(await cache.get('key', async () => 'next')).to.equal('next');
                    }
                );

                withConnection.test(
                    'Rejects a value JSON cannot store, caching nothing',
                    async ({ instance }) => {
                        const cache = instance();
                        const error: unknown = await expect(
                            cache.get('key', async () => undefined as unknown as Json)
                        ).to.be.rejectedWith(
                            LeaseCacheValueError,
                            'Loaded value for "key" is not JSON'
                        );
                        expect(error).to.include({ name: 'LeaseCacheValueError', key: 'key' });

                        expect(await cache.get('key', async () => 'next')).to.equal('next');
                    }
                );

                withConnection.test(
                    'Rejects a stored value that is not JSON, without loading',
                    async ({ instance, prefix, valkey }) => {
                        const storedKey = [prefix, '{key}', 'value'].join(':');
                        await valkey.set(storedKey, 'not JSON', 'PX', 60_000);

                        const error: unknown = await expect(
                            instance().get('key', async () => 'value')
                        ).to.be.rejectedWith(
                            LeaseCacheEntryError,
                            'The value stored for key "key" isn\'t JSON'
                        );
                        expect(error).to.include({ name: 'LeaseCacheEntryError', key: 'key' });
                        expect(error).to.have.property('cause').that.is.an.instanceOf(SyntaxError);
                    }
                );

                withConnection.test('Caches values typed with interfaces', async ({ instance }) => {
                    interface Address {
                        city: string;
                    }
                    interface User {
                        id: number;
                        address: Address;
                        tags: readonly string[];
                        nickname?: string;
                    }
                    const user: User = { id: 1, address: { city: 'Shire' }, tags: ['hobbit'] };
                    const cache = instance();

                    const loaded = await cache.get('key', async () => user);
                    expectTypeOf(loaded).toEqualTypeOf<User>();
                    expect(loaded).to.deep.equal(user);
                    expect(await cache.get('key', async () => user)).to.deep.equal(user);

                    interface Event {
                        at: Date;
                    }
                    const event: Event = { at: new Date() };
                    // @ts-expect-error -- a `Date` doesn't survive JSON
                    expect(await cache.get('event', async () => event)).to.equal(event);
                    // @ts-expect-error -- read from the cache, as a string
                    expect(await cache.get('event', async () => event)).to.deep.equal({
                        at: event.at.toISOString(),
                    });
                    // @ts-expect-error -- `undefined` isn't JSON
                    await expect(cache.get('nothing', async () => {})).to.be.rejectedWith(
                        LeaseCacheValueError
                    );
                });

                withConnection.test('Rejects with what the loader threw', async ({ instance }) => {
                    const failure = new Error('Database is down');

                    await expect(
                        instance().get('key', async () => {
                            throw failure;
                        })
                    ).to.be.rejectedWith(failure);
                });

                withConnection.test('Caches nothing when loading fails', async ({ instance }) => {
                    const cache = instance();
                    await expect(
                        cache.get('key', async () => {
                            throw new Error('Database is down');
                        })
                    ).to.be.rejected;

                    expect(await cache.get('key', async () => 'value')).to.equal('value');
                });
            });

            suite('read', () => {
                withConnection.test(
                    'Says a loaded value was cached, and for how long',
                    async ({ instance }) => {
                        const read = instance().read('key', async () => ({ id: 1 }), {
                            ttlMs: 5000,
                        });

                        expectTypeOf(read).toEqualTypeOf<Promise<ReadResult<{ id: number }>>>();
                        expect(await read).to.deep.equal({
                            value: { id: 1 },
                            source: 'filled',
                            ttlMs: 5000,
                        });
                    }
                );

                withConnection.test(
                    'Says a cached value was a hit, with the time it has left',
                    async ({ instance }) => {
                        const cache = instance();
                        await cache.get('key', async () => 'value', { ttlMs: 5000 });

                        const read = await cache.read('key', async () => 'other');

                        expect(read).to.include({ value: 'value', source: 'hit' });
                        expect(read.ttlMs).to.be.within(1, 5000);
                    }
                );

                withConnection.test(
                    'Says a load that lost its lease was not cached',
                    async ({ instance }) => {
                        const cache = instance();
                        const loader = controlledLoader<string>();
                        const outdated = cache.read('key', loader.load);
                        await loader.called(1);
                        await cache.invalidate('key');
                        await loader.resolve(1, 'old');

                        expect(await outdated).to.deep.equal({
                            value: 'old',
                            source: 'lost',
                            ttlMs: 0,
                        });
                    }
                );

                withConnection.test(
                    'Reports a load that outlived its lease',
                    async ({ instance }) => {
                        const expired: [string, number][] = [];
                        const cache = instance({
                            leaseMs: 50,
                            onLeaseExpired: (key, elapsedMs) => {
                                expired.push([key, elapsedMs]);
                            },
                        });

                        const read = await cache.read('key', async () => {
                            await delay(75);
                            return 'slow';
                        });

                        expect(read).to.include({ value: 'slow', source: 'lost' });
                        expect(expired).to.have.lengthOf(1);
                        const [[key, elapsedMs]] = expired as [[string, number]];
                        expect(key).to.equal('key');
                        expect(elapsedMs).to.be.at.least(50);
                    }
                );

                withConnection.test(
                    "Doesn't report a load that an invalidation outdated",
                    async ({ instance }) => {
                        const expired: string[] = [];
                        const cache = instance({
                            leaseMs: 60_000,
                            onLeaseExpired: key => {
                                expired.push(key);
                            },
                        });

                        const read = await cache.read('key', async () => {
                            await cache.invalidate('key');
                            return 'old';
                        });

                        expect(read).to.include({ value: 'old', source: 'lost' });
                        expect(expired).to.deep.equal([]);
                    }
                );

                withConnection.test('Says a stale value was not cached', async ({ instance }) => {
                    const [first, second] = [
                        instance({ staleMs: 60_000 }),
                        instance({ staleMs: 60_000 }),
                    ];
                    await first.get('key', async () => 'old');
                    await first.invalidate('key');
                    const loader = controlledLoader<string>();
                    const fromFirst = first.get('key', loader.load);
                    await loader.called(1);

                    expect(await second.read('key', loader.load)).to.deep.equal({
                        value: 'old',
                        source: 'stale',
                        ttlMs: 0,
                    });
                    await loader.resolve(1, 'new');
                    await fromFirst;
                });

                withConnection.test(
                    'Says a load after waiting waitMs was not cached',
                    async ({ instance }) => {
                        const [first, second] = [instance(), instance({ waitMs: 0 })];
                        const loader = controlledLoader<string>();
                        const fromFirst = first.get('key', loader.load);
                        await loader.called(1);

                        const fromSecond = second.read('key', loader.load);
                        await loader.resolve(2, 'second');

                        expect(await fromSecond).to.deep.equal({
                            value: 'second',
                            source: 'timeout',
                            ttlMs: 0,
                        });
                        await loader.resolve(1, 'first');
                        await fromFirst;
                    }
                );
            });

            suite('leases', () => {
                withConnection.test(
                    'Loads a key missed by every instance once',
                    async ({ instance }) => {
                        const waiting = pDefer();
                        const [first, second] = [
                            instance(),
                            instance({
                                onWait: () => {
                                    waiting.resolve();
                                },
                            }),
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

                withConnection.test(
                    'Calls onWait once for each wait',
                    async ({ connection, instance }) => {
                        const waits: string[] = [];
                        const polledAgain = pDefer();
                        let polls = 0;
                        const [first, second] = [
                            instance(),
                            instance({
                                // Counts the waiting reader's checks, to resolve once it checked a few times
                                connection: {
                                    eval: async (...args) => {
                                        polls++;
                                        if (polls === 3) {
                                            polledAgain.resolve();
                                        }
                                        return connection.eval(...args);
                                    },
                                },
                                onWait: key => {
                                    waits.push(key);
                                },
                            }),
                        ];
                        const loader = controlledLoader<string>();
                        const fromFirst = first.get('key', loader.load);
                        await loader.called(1);
                        const fromSecond = second.get('key', loader.load);

                        await polledAgain.promise;
                        await loader.resolve(1, 'value');
                        await Promise.all([fromFirst, fromSecond]);

                        expect(waits).to.deep.equal(['key']);
                    }
                );

                withConnection.test(
                    'Lets a waiting instance load when the holder fails',
                    async ({ instance }) => {
                        const waiting = pDefer();
                        const [first, second] = [
                            instance(),
                            instance({
                                onWait: () => {
                                    waiting.resolve();
                                },
                            }),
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

                withConnection.test(
                    'Loads without caching after waiting waitMs',
                    async ({ instance }) => {
                        const [first, second] = [instance(), instance({ waitMs: 0 })];
                        const loader = controlledLoader<string>();

                        const fromFirst = first.get('key', loader.load);
                        await loader.called(1);
                        const fromSecond = second.get('key', loader.load);
                        await loader.resolve(2, 'second');
                        expect(await fromSecond).to.equal('second');
                        await loader.resolve(1, 'first');
                        await fromFirst;

                        // Only the lease holder cached its value
                        expect(await second.get('key', async () => 'unused')).to.equal('first');
                    }
                );
            });

            suite('invalidate', () => {
                withConnection.test('Loads an invalidated key again', async ({ instance }) => {
                    const cache = instance();
                    await cache.get('key', async () => 'old');

                    await cache.invalidate('key');

                    expect(await cache.get('key', async () => 'new')).to.equal('new');
                });

                withConnection.test(
                    'Never caches a load that finishes after an invalidation',
                    async ({ instance }) => {
                        const cache = instance();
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

                withConnection.test(
                    'Lets the next read load right away, rather than wait on the invalidated lease',
                    async ({ instance }) => {
                        const cache = instance();
                        const loader = controlledLoader<string>();
                        const outdated = cache.get('key', loader.load);
                        await loader.called(1);

                        await cache.invalidate('key');

                        expect(await cache.get('key', async () => 'new')).to.equal('new');
                        await loader.resolve(1, 'old');
                        await outdated;
                    }
                );
            });
            suite('stale while waiting', () => {
                withConnection.test(
                    'Serves the invalidated value to readers that would wait on the next load',
                    async ({ instance }) => {
                        const [first, second] = [
                            instance({ staleMs: 60_000 }),
                            instance({ staleMs: 60_000 }),
                        ];
                        await first.get('key', async () => 'old');
                        await first.invalidate('key');
                        const loader = controlledLoader<string>();

                        const fromFirst = first.get('key', loader.load);
                        await loader.called(1);

                        expect(await second.get('key', loader.load)).to.equal('old');
                        await loader.resolve(1, 'new');
                        expect(await fromFirst).to.equal('new');
                        expect(loader.calls()).to.equal(1);
                    }
                );

                withConnection.test(
                    'Drops the stale value once the new one is cached',
                    async ({ instance, prefix, valkey }) => {
                        const waiting = pDefer();
                        const [first, second] = [
                            instance({ staleMs: 60_000 }),
                            instance({
                                staleMs: 60_000,
                                onWait: () => {
                                    waiting.resolve();
                                },
                            }),
                        ];
                        await first.get('key', async () => 'old');
                        await first.invalidate('key');
                        await first.get('key', async () => 'new');
                        // The new value expires, without an invalidation to keep it as stale
                        await valkey.del([prefix, '{key}', 'value'].join(':'));
                        const loader = controlledLoader<string>();

                        const fromFirst = first.get('key', loader.load);
                        await loader.called(1);
                        const fromSecond = second.get('key', loader.load);

                        // Waits rather than serve 'old', older than what was cached since
                        await waiting.promise;
                        await loader.resolve(1, 'newer');
                        expect(await Promise.all([fromFirst, fromSecond])).to.deep.equal([
                            'newer',
                            'newer',
                        ]);
                    }
                );

                withConnection.test(
                    'Keeps the stale value for staleMs',
                    async ({ instance, prefix, valkey }) => {
                        const cache = instance({ staleMs: 30_000 });
                        await cache.get('key', async () => 'old');

                        await cache.invalidate('key');

                        const staleKey = [prefix, '{key}', 'stale'].join(':');
                        expect(await valkey.pttl(staleKey)).to.be.within(1, 30_000);
                    }
                );

                withConnection.test(
                    'Keeps no stale value by default',
                    async ({ instance, prefix, valkey }) => {
                        const cache = instance();
                        await cache.get('key', async () => 'old');

                        await cache.invalidate('key');

                        const staleKey = [prefix, '{key}', 'stale'].join(':');
                        expect(await valkey.exists(staleKey)).to.equal(0);
                    }
                );
            });
        });
    }
});
