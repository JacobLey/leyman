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

            // Vitest's default `stack` sequence runs afterEach hooks in reverse
            await expect(second!(fakeTestContext())).rejects.toThrow(HookOrderError);
            await expect(second!(fakeTestContext())).rejects.toThrow(message);
            await first!(fakeTestContext());
        });

        test('afterAll', async () => {
            const { registered, chain } = createFakeVitest();
            chain.afterAll(() => ({ abc: 123 })).afterAll(() => {});

            const [first, second] = registered.afterAll;

            await expect(second!({})).rejects.toThrow(HookOrderError);
            await expect(second!({})).rejects.toThrow(message);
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

    describe('Failed hooks still propagate existing context', () => {
        test('beforeEach', async () => {
            const { registered, chain } = createFakeVitest();
            let teardownContext: object | null = null;
            chain
                .beforeEach(() => ({ abc: 123 }))
                .beforeEach(() => {
                    throw new Error('<ERROR>');
                })
                .afterEach(ctx => {
                    teardownContext = ctx;
                });

            const testContext = fakeTestContext();
            const [first, second] = registered.beforeEach;
            await first!(testContext);
            await expect(second!(testContext)).rejects.toThrow('<ERROR>');
            await registered.afterEach[0]!(testContext);

            expect(teardownContext).toEqual({ abc: 123 });
        });

        test('beforeAll', async () => {
            const { registered, chain } = createFakeVitest();
            let teardownContext: object | null = null;
            chain
                .beforeAll(() => ({ abc: 123 }))
                .beforeAll(() => {
                    throw new Error('<ERROR>');
                })
                .afterAll(ctx => {
                    teardownContext = ctx;
                });

            const [first, second] = registered.beforeAll;
            await first!({});
            await expect(second!({})).rejects.toThrow('<ERROR>');
            // After the internal hooks that mark the end of each `beforeAll` hook's suite
            await registered.afterAll.at(-1)!({});

            expect(teardownContext).toEqual({ abc: 123 });
        });
    });
});
