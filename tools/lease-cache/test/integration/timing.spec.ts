import type { LeaseCacheConnection, ReadResult } from 'lease-cache';
import type { FakeClock } from '#test/helpers/clock.js';
import pDefer from 'p-defer';
import { expect } from '@leyman/expect';
import { LeaseCache } from 'lease-cache';
import { beforeEach, suite } from 'mocha-chain';
import { fakeClock } from '#test/helpers/clock.js';
import { controlledLoader } from '#test/helpers/loader.js';

const waits = ['wait', null] as const;
const hit = ['hit', '"cached"', 1000] as const;

/**
 * When what matters is the exact millisecond something happens at. Each test sets the time, and what Valkey answers.
 */
suite('Timing', () => {
    const withClock = beforeEach(() => {
        const clock = fakeClock();
        /**
         * A connection that answers each command with what `answer` returns for it.
         *
         * @param answer - Given the command's number, from 1
         * @returns Connection, and when each command was sent
         */
        const answering = (
            answer: (call: number) => unknown
        ): { connection: LeaseCacheConnection; sentAt: readonly number[] } => {
            const sentAt: number[] = [];
            return {
                connection: {
                    eval: async () => {
                        sentAt.push(clock.now());
                        return answer(sentAt.length);
                    },
                },
                sentAt,
            };
        };
        return { clock, answering };
    });
    withClock.afterEach(({ clock }) => {
        clock.restore();
    });

    const options = { prefix: 'unused', ttlMs: 1000, leaseMs: 100, pollMs: 100, waitMs: 100 };

    suite('onLeaseExpired', () => {
        withClock.test('Is told how long the load took, from leaseMs on', async context => {
            const { clock, answering } = context;
            const expired: [string, number][] = [];
            // Gives the lease, which is gone by the time the value is there to cache
            const { connection } = answering(call => (call === 1 ? ['lease'] : 0));
            const cache = new LeaseCache({
                ...options,
                connection,
                onLeaseExpired: (key, elapsedMs) => {
                    expired.push([key, elapsedMs]);
                },
            });

            await cache.get('key', async () => {
                await clock.advanceTo(options.leaseMs);
                return 'slow';
            });

            expect(expired).to.deep.equal([['key', options.leaseMs]]);
        });

        withClock.test('Is optional', async ({ clock, answering }) => {
            const { connection } = answering(call => (call === 1 ? ['lease'] : 0));
            const cache = new LeaseCache({ ...options, connection });

            const read = await cache.read('key', async () => {
                await clock.advanceTo(options.leaseMs);
                return 'slow';
            });

            expect(read).to.deep.equal({ value: 'slow', source: 'lost', ttlMs: 0 });
        });
    });

    suite('Reads of one key in one instance', () => {
        /**
         * Notes when a read is done.
         *
         * @param clock - Time to note
         * @param read - To wait for
         * @returns Where its value came from, and when it had it
         */
        const timed = async (
            clock: FakeClock,
            read: Promise<ReadResult<unknown>>
        ): Promise<{ source: string; at: number }> => {
            const { source } = await read;
            return { source, at: clock.now() };
        };
        const load = async (): Promise<string> => 'loaded';

        withClock.test(
            'Do not wait past waitMs for a check another read makes later',
            async ({ clock, answering }) => {
                const late = pDefer<unknown>();
                const { connection } = answering(async call => (call === 1 ? late.promise : waits));
                const cache = new LeaseCache({ ...options, connection });

                const first = timed(clock, cache.read('key', load));
                await clock.advanceTo(5);
                // Checks again at 105
                const second = timed(clock, cache.read('key', load));
                await clock.advanceTo(10);
                late.resolve(waits);
                await clock.advanceTo(105);

                expect(await first).to.deep.equal({ source: 'timeout', at: 100 });
                expect(await second).to.deep.equal({ source: 'timeout', at: 105 });
            }
        );

        withClock.test(
            'Share a check made just as they run out of time',
            async ({ clock, answering }) => {
                const { connection, sentAt } = answering(() => waits);
                const cache = new LeaseCache({ ...options, connection });

                const reads = Promise.all([cache.read('key', load), cache.read('key', load)]);
                await clock.advanceTo(100);
                await reads;

                expect(sentAt).to.deep.equal([0, 0, 100]);
            }
        );

        withClock.test(
            'Share a check while an earlier one, too late for another read, is still to come',
            async ({ clock, answering }) => {
                const late = pDefer<unknown>();
                const { connection, sentAt } = answering(async call => {
                    if (call === 1) {
                        return late.promise;
                    }
                    return clock.now() > 200 ? hit : waits;
                });
                const cache = new LeaseCache({ ...options, connection });

                const first = cache.read('key', load);
                await clock.advanceTo(5);
                // Checks again at 105, too late for the first, which makes a check of its own at 100
                const second = cache.read('key', load);
                await clock.advanceTo(10);
                late.resolve(waits);
                await clock.advanceTo(101);
                // Checks again at 201, in time for the fourth
                const third = cache.read('key', load);
                await clock.advanceTo(110);
                const fourth = cache.read('key', load);
                await clock.advanceTo(210);
                await Promise.all([first, second, third, fourth]);

                expect(sentAt).to.deep.equal([0, 5, 100, 101, 105, 110, 201]);
            }
        );

        withClock.test(
            'Load once between them when a check gives one the lease',
            async ({ clock, answering }) => {
                // Both find the lease taken, then it is free for the check they share. The value is cached after that
                const answers = [waits, waits, ['lease'], 1, hit];
                const { connection } = answering(call => answers[call - 1]);
                const cache = new LeaseCache({ ...options, connection, pollMs: 10 });

                const reads = Promise.all([cache.read('key', load), cache.read('key', load)]);
                await clock.advanceTo(20);

                expect(await reads).to.deep.equal([
                    { value: 'loaded', source: 'filled', ttlMs: 1000 },
                    { value: 'cached', source: 'hit', ttlMs: 1000 },
                ]);
            }
        );

        withClock.test(
            'Load again once a load without a lease is done',
            async ({ clock, answering }) => {
                const { connection } = answering(() => waits);
                const cache = new LeaseCache({ ...options, connection });
                let loads = 0;
                const count = async (): Promise<number> => {
                    loads++;
                    return loads;
                };

                const first = cache.get('key', count);
                await clock.advanceTo(10);
                const second = cache.get('key', count);
                await clock.advanceTo(110);

                expect(await Promise.all([first, second])).to.deep.equal([1, 2]);
            }
        );

        withClock.test(
            'Share a load without a lease after an earlier one is done',
            async ({ clock, answering }) => {
                const { connection } = answering(() => waits);
                const cache = new LeaseCache({ ...options, connection });
                const loader = controlledLoader<string>();

                const first = cache.get('key', loader.load);
                await clock.advanceTo(110);
                // The first loads since 100, before these started
                const second = cache.get('key', loader.load);
                await clock.advanceTo(120);
                const third = cache.get('key', loader.load);
                await clock.advanceTo(210);
                await loader.resolve(1, 'old');
                await clock.advanceTo(220);

                expect(loader.calls()).to.equal(2);
                await loader.resolve(2, 'new');
                expect(await Promise.all([first, second, third])).to.deep.equal([
                    'old',
                    'new',
                    'new',
                ]);
            }
        );
    });
});
