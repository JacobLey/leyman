import type * as vitest from 'vitest';
import type { VitestMethods } from '#internal/lib/vitest-chain.js';
import { describe, expect, test } from 'vitest';
import { HookContextError, HookOrderError } from 'vitest-chain';
import { createVitestChain } from '#internal/lib/vitest-chain.js';

/**
 * Fake vitest methods that record callbacks, so tests can control execution order.
 *
 * @returns recorded callbacks and fake methods
 */
const createFakeVitest = () => {
    type Registered = (...args: unknown[]) => Promise<void>;

    const registered = {
        beforeAll: [] as Registered[],
        beforeEach: [] as Registered[],
        test: [] as Registered[],
        afterEach: [] as Registered[],
        afterAll: [] as Registered[],
    };
    const hook = (name: keyof typeof registered) => (fn: () => Promise<void>) => {
        registered[name].push(fn);
    };
    const fakeTest = (_name: string, fn: () => Promise<void>) => {
        registered.test.push(fn);
    };
    const fakeDescribe = (_name: string, fn: () => Promise<void> | void) => {
        void fn();
    };
    const methods: VitestMethods = {
        describe: Object.assign(fakeDescribe, { only: fakeDescribe, skip: fakeDescribe }),
        beforeAll: hook('beforeAll'),
        beforeEach: hook('beforeEach'),
        test: Object.assign(fakeTest, { only: fakeTest, skip: fakeTest }),
        afterEach: hook('afterEach'),
        afterAll: hook('afterAll'),
    };
    return { registered, chain: createVitestChain(methods) };
};

const fakeTestContext = (): vitest.TestContext =>
    ({ task: { name: '<test>' } }) as unknown as vitest.TestContext;

describe('Failure cases', () => {
    describe('Hooks executed out of order', () => {
        const message = 'hook has not run';

        test('afterEach', async () => {
            const { registered, chain } = createFakeVitest();
            chain.afterEach(() => ({ abc: 123 })).afterEach(() => {});

            const [first, second] = registered.afterEach;
            const [suiteStart] = registered.beforeEach;
            const testContext = fakeTestContext();

            await suiteStart!(testContext);
            // Vitest's default `stack` sequence runs afterEach hooks in reverse
            await expect(second!(testContext)).rejects.toThrow(HookOrderError);
            await expect(second!(testContext)).rejects.toThrow(message);
            await first!(testContext);
        });

        test('afterAll', async () => {
            const { registered, chain } = createFakeVitest();
            chain.afterAll(() => ({ abc: 123 })).afterAll(() => {});

            const [first, second] = registered.afterAll;
            const [suiteStart] = registered.beforeAll;

            await suiteStart!({});
            // Run once: the start of the suite is recorded for one run of the hook
            const outOfOrder = second!({});
            await expect(outOfOrder).rejects.toThrow(HookOrderError);
            await expect(outOfOrder).rejects.toThrow(message);
            await first!({});
        });
    });

    test('Hook returns a class instance', async () => {
        const { registered, chain } = createFakeVitest();
        chain.beforeEach(() => new URL('https://example.com'));

        await expect(registered.beforeEach[0]!(fakeTestContext())).rejects.toThrow(
            HookContextError
        );
    });

    describe('Hooks chained from a failed hook do not run', () => {
        test('beforeEach', async () => {
            const { registered, chain } = createFakeVitest();
            const teardownContexts: Record<string, object> = {};
            const withAbc = chain.beforeEach(() => ({ abc: 123 }));
            withAbc
                .beforeEach(() => {
                    throw new Error('<ERROR>');
                })
                .afterEach(ctx => {
                    teardownContexts.failed = ctx;
                });
            withAbc.afterEach(ctx => {
                teardownContexts.succeeded = ctx;
            });

            const testContext = fakeTestContext();
            const [first, second] = registered.beforeEach;
            await first!(testContext);
            await expect(second!(testContext)).rejects.toThrow('<ERROR>');
            for (const afterEach of registered.afterEach) {
                await afterEach(testContext);
            }

            expect(teardownContexts).toEqual({ succeeded: { abc: 123 } });
        });

        test('beforeAll', async () => {
            const { registered, chain } = createFakeVitest();
            const teardownContexts: Record<string, object> = {};
            const withAbc = chain.beforeAll(() => ({ abc: 123 }));
            withAbc
                .beforeAll(() => {
                    throw new Error('<ERROR>');
                })
                .afterAll(ctx => {
                    teardownContexts.failed = ctx;
                });
            withAbc.afterAll(ctx => {
                teardownContexts.succeeded = ctx;
            });

            const [first, second] = registered.beforeAll;
            await first!({});
            await expect(second!({})).rejects.toThrow('<ERROR>');
            // The `beforeAll` hooks stopped at the failure, so the internal ones that record the start of the suite
            // don't run
            for (const afterAll of registered.afterAll) {
                await afterAll({});
            }

            expect(teardownContexts).toEqual({ succeeded: { abc: 123 } });
        });
    });
});
