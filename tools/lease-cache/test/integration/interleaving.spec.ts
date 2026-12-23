import type { Run } from '#test/helpers/interleaving.js';
import { syncBuiltinESMExports } from 'node:module';
import { mock } from 'node:test';
import { Redis } from 'ioredis';
import { expect } from '@leyman/expect';
import { before, suite } from 'mocha-chain';
import { everyOrder, someOrders } from '#test/helpers/interleaving.js';

/**
 * Collects what went wrong in any run, with what led to it, and how many runs there were.
 *
 * @param runs - from `everyOrder` or `someOrders`
 * @returns what failed, how many runs there were, and the most loads one had
 */
const problemsOf = async (runs: AsyncIterable<Run>) => {
    const failures: { problems: readonly string[]; log: readonly string[] }[] = [];
    let count = 0;
    let loads = 0;
    for await (const { problems, log, loads: runLoads } of runs) {
        count++;
        loads = Math.max(loads, runLoads);
        if (problems.length > 0) {
            failures.push({ problems, log });
        }
    }
    return { failures, count, loads };
};

suite('Interleaving', () => {
    const context = before(() => {
        mock.timers.enable({ apis: ['setTimeout'] });
        // Names imported from `node:timers/promises` only follow the mock once told to
        syncBuiltinESMExports();
        return { valkey: new Redis('redis://valkey:6379/5') };
    });
    context.after(async ({ valkey }) => {
        mock.timers.reset();
        syncBuiltinESMExports();
        await valkey.quit();
    });

    context.test('A resent command leaves no reader waiting for nobody', async ({ valkey }) => {
        const { failures, count, loads } = await problemsOf(
            everyOrder(valkey, { processes: [1, 1], resends: 1, waitMs: 60_000 })
        );

        expect(failures).to.deep.equal([]);
        expect(count).to.be.above(1000);
        expect(loads).to.equal(1);
    });

    for (const [name, waitMs] of [
        ['Readers that wait', 60_000],
        ['Readers that load without a lease', 0],
    ] as const) {
        context.test(`${name} never get what an invalidation removed`, async ({ valkey }) => {
            const { failures } = await problemsOf(
                someOrders(
                    valkey,
                    {
                        processes: [3, 1],
                        changes: 2,
                        expiries: 1,
                        resends: 1,
                        waitMs,
                    },
                    1000
                )
            );

            expect(failures).to.deep.equal([]);
        });
    }
});
