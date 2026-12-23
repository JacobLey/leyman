import type * as vitest from 'vitest';
import type {
    AllowableAdditionalContext,
    CheckedAdditionalContext,
    EmptyContext,
    MergeContext,
} from 'test-chain-core';

/**
 * Arguments vitest passes to each kind of hook/test.
 *
 * `beforeAll`/`afterAll` are derived from vitest's own signatures. Per-test hooks are declared with a second `suite`
 * argument there, but vitest calls them with the test context alone.
 */
export type BeforeAllArgs = Parameters<Parameters<typeof vitest.beforeAll>[0]>;
export type AfterAllArgs = Parameters<Parameters<typeof vitest.afterAll>[0]>;
export type BeforeEachArgs = [context: vitest.TestContext];
export type AfterEachArgs = [context: vitest.TestContext];
export type TestArgs = [context: vitest.TestContext];

/**
 * Options Vitest takes for a test, such as `timeout` and `retry`.
 */
export type TestOptions = Omit<vitest.TestOptions, 'shuffle'>;

// Test

/**
 * A test may return anything, as in Vitest, which awaits a promise and ignores any other value. So an expression body
 * such as `() => expect(x).toBe(1)` is a valid test.
 *
 * @template ExistingContext - context of the hooks the test is chained from
 */
export interface ExclusiveContextualTest<ExistingContext extends object> {
    /**
     * Without a callback, Vitest reports the test as still to be written.
     */
    (
        name: string,
        fn?: (ctx: ExistingContext, ...args: TestArgs) => unknown,
        timeout?: number
    ): void;
    (
        name: string,
        options: TestOptions,
        fn?: (ctx: ExistingContext, ...args: TestArgs) => unknown
    ): void;
}
export interface ContextualTest<ExistingContext extends object>
    extends ExclusiveContextualTest<ExistingContext> {
    skip: ExclusiveContextualTest<ExistingContext>;
    only: ExclusiveContextualTest<ExistingContext>;
}

export interface ExclusiveEntrypointTest {
    /**
     * Without a callback, Vitest reports the test as still to be written.
     */
    (name: string, fn?: (...args: TestArgs) => unknown, timeout?: number): void;
    (name: string, options: TestOptions, fn?: (...args: TestArgs) => unknown): void;
}
export interface EntrypointTest extends ExclusiveEntrypointTest {
    skip: ExclusiveEntrypointTest;
    only: ExclusiveEntrypointTest;
}

// After Each

export type ContextualAfterEachHook<ExistingContext extends object> = <
    AdditionalContext extends AllowableAdditionalContext,
>(
    fn: (
        ctx: ExistingContext,
        ...args: AfterEachArgs
    ) => AdditionalContext & CheckedAdditionalContext<AdditionalContext>,
    timeout?: number
) => AfterEachChain<ExistingContext, AdditionalContext>;
export interface AfterEachChain<
    ExistingContext extends object,
    AdditionalContext extends AllowableAdditionalContext,
> {
    afterEach: ContextualAfterEachHook<MergeContext<ExistingContext, Awaited<AdditionalContext>>>;
}
export type EntrypointAfterEachHook = <AdditionalContext extends AllowableAdditionalContext>(
    fn: (...args: AfterEachArgs) => AdditionalContext & CheckedAdditionalContext<AdditionalContext>,
    timeout?: number
) => AfterEachChain<EmptyContext, AdditionalContext>;

// After All

export type ContextualAfterAllHook<ExistingContext extends object> = <
    AdditionalContext extends AllowableAdditionalContext,
>(
    fn: (
        ctx: ExistingContext,
        ...args: AfterAllArgs
    ) => AdditionalContext & CheckedAdditionalContext<AdditionalContext>,
    timeout?: number
) => AfterAllChain<ExistingContext, AdditionalContext>;
export interface AfterAllChain<
    ExistingContext extends object,
    AdditionalContext extends AllowableAdditionalContext,
> {
    afterAll: ContextualAfterAllHook<MergeContext<ExistingContext, Awaited<AdditionalContext>>>;
}
export type EntrypointAfterAllHook = <AdditionalContext extends AllowableAdditionalContext>(
    fn: (...args: AfterAllArgs) => AdditionalContext & CheckedAdditionalContext<AdditionalContext>,
    timeout?: number
) => AfterAllChain<EmptyContext, AdditionalContext>;

// Before Each

export type ContextualBeforeEachHook<ExistingContext extends object> = <
    AdditionalContext extends AllowableAdditionalContext,
>(
    fn: (
        ctx: ExistingContext,
        ...args: BeforeEachArgs
    ) => AdditionalContext & CheckedAdditionalContext<AdditionalContext>,
    timeout?: number
) => BeforeEachChain<ExistingContext, AdditionalContext>;
export interface BeforeEachChain<
    ExistingContext extends object,
    AdditionalContext extends AllowableAdditionalContext,
> extends AfterEachChain<ExistingContext, AdditionalContext> {
    beforeEach: ContextualBeforeEachHook<MergeContext<ExistingContext, Awaited<AdditionalContext>>>;
    it: ContextualTest<MergeContext<ExistingContext, Awaited<AdditionalContext>>>;
    test: ContextualTest<MergeContext<ExistingContext, Awaited<AdditionalContext>>>;
}
export type EntrypointBeforeEachHook = <AdditionalContext extends AllowableAdditionalContext>(
    fn: (
        ...args: BeforeEachArgs
    ) => AdditionalContext & CheckedAdditionalContext<AdditionalContext>,
    timeout?: number
) => BeforeEachChain<EmptyContext, AdditionalContext>;

// Before All

export type ContextualBeforeAllHook<ExistingContext extends object> = <
    AdditionalContext extends AllowableAdditionalContext,
>(
    fn: (
        ctx: ExistingContext,
        ...args: BeforeAllArgs
    ) => AdditionalContext & CheckedAdditionalContext<AdditionalContext>,
    timeout?: number
) => BeforeAllChain<ExistingContext, AdditionalContext>;
export interface BeforeAllChain<
    ExistingContext extends object,
    AdditionalContext extends AllowableAdditionalContext,
> extends AfterAllChain<ExistingContext, AdditionalContext>,
        BeforeEachChain<ExistingContext, AdditionalContext> {
    beforeAll: ContextualBeforeAllHook<MergeContext<ExistingContext, Awaited<AdditionalContext>>>;
}
export type EntrypointBeforeAllHook = <AdditionalContext extends AllowableAdditionalContext>(
    fn: (...args: BeforeAllArgs) => AdditionalContext & CheckedAdditionalContext<AdditionalContext>,
    timeout?: number
) => BeforeAllChain<EmptyContext, AdditionalContext>;

// Describe

export interface ExclusiveContextualDescribe {
    (name: string, fn?: () => Promise<void> | void, timeout?: number): void;
    (name: string, options: vitest.SuiteOptions, fn?: () => Promise<void> | void): void;
}
export interface ContextualDescribe extends ExclusiveContextualDescribe {
    skip: ExclusiveContextualDescribe;
    only: ExclusiveContextualDescribe;
}
