import type {
    Hook,
    HookFunction,
    Context as MochaContext,
    Runnable as MochaRunnable,
    Test as MochaTest,
    SuiteFunction,
    TestFunction,
} from 'mocha';
import type {
    ContextualSuite,
    EntrypointAfterEachHook,
    EntrypointAfterHook,
    EntrypointBeforeEachHook,
    EntrypointBeforeHook,
    EntrypointTest,
} from './types.js';
import { createChain } from 'test-chain-core';

export interface MochaMethods {
    suite: SuiteFunction;
    before: HookFunction | HookFunction<Hook>;
    beforeEach: HookFunction | HookFunction<Hook>;
    test: TestFunction;
    afterEach: HookFunction | HookFunction<Hook>;
    after: HookFunction | HookFunction<Hook>;
}

export interface MochaChain {
    suite: ContextualSuite;
    before: EntrypointBeforeHook;
    beforeEach: EntrypointBeforeEachHook;
    test: EntrypointTest;
    afterEach: EntrypointAfterEachHook;
    after: EntrypointAfterHook;
}

/**
 * Hook or test Mocha started last.
 */
const latest: { runnable?: MochaRunnable } = {};

/**
 * Mocha runs one hook or test at a time, so it has moved on from one once the next starts, or once it failed or
 * timed out. The last two are for the last one of a file, as workers of `--parallel` then load another. A failed
 * attempt of a test with retries isn't marked as failed, but the next attempt always follows it.
 *
 * @param thisArg - context Mocha calls hooks and tests with
 * @returns whether Mocha has moved on from what it is calling now
 */
const trackRun = (thisArg: unknown): (() => boolean) => {
    const runnable = (thisArg as MochaContext).runnable();
    latest.runnable = runnable;
    return () => latest.runnable !== runnable || runnable.isFailed() || runnable.timedOut;
};

/**
 * Build mocha-chain methods on top of the provided mocha methods.
 *
 * @param methods - Mocha's native BDD/TDD methods
 * @returns chain-able methods
 */
export const createMochaChain = (methods: MochaMethods): MochaChain => {
    // Built outside the cast, as StrykerJS doesn't mutate code inside a type assertion
    const chain = createChain<MochaTest>({
        methods,
        trackRun,
        currentTest: {
            inHook: thisArg => (thisArg as MochaContext).currentTest!,
            inTest: thisArg => (thisArg as MochaContext).test as MochaTest,
        },
        supportsDone: true,
        allowAsyncSuites: false,
        names: {
            before: ['before', 'suiteSetup'],
            beforeEach: ['beforeEach', 'setup'],
            test: ['it', 'specify', 'test'],
            skipTest: ['xit'],
            afterEach: ['afterEach', 'teardown'],
            after: ['after', 'suiteTeardown'],
        },
    });
    return chain as unknown as MochaChain;
};
