import type { Done, Context as MochaContext, Suite as MochaSuite, Test as MochaTest } from 'mocha';
import type {
    AllowableAdditionalContext,
    CheckedAdditionalContext,
    EmptyContext,
    MergeContext,
} from 'test-chain-core';

/**
 * What a test that declares `done` may return: Mocha fails one that also returns a promise, and mocha-chain one that
 * returns any truthy value.
 *
 * A test without `done` may return anything, as in Mocha, which awaits a promise and ignores any other value. So an
 * expression body such as `() => expect(x).to.equal(1)` is a valid test.
 */
export type ValidDoneReturnTypes = 0 | 0n | '' | false | null | undefined | void;

export interface GenericContextualHook {
    <AdditionalContext extends AllowableAdditionalContext>(
        fn: (
            this: MochaContext,
            ctx: object,
            done: Done
        ) => AdditionalContext & CheckedAdditionalContext<AdditionalContext>
    ): object;
    <AdditionalContext extends AllowableAdditionalContext>(
        name: string,
        fn: (
            this: MochaContext,
            ctx: object,
            done: Done
        ) => AdditionalContext & CheckedAdditionalContext<AdditionalContext>
    ): object;
}

export interface GenericContextualTest {
    (
        name: string,
        fn: (this: MochaContext, ctx: object, done: Done) => ValidDoneReturnTypes
    ): MochaTest;
    // eslint-disable-next-line @typescript-eslint/unified-signatures -- Separate overloads type each callback's parameters, which a union of callbacks leaves untyped
    (name: string, fn: (this: MochaContext, ctx: object) => unknown): MochaTest;
}

// Test

export interface ExclusiveContextualTest<ExistingContext extends object>
    extends GenericContextualTest {
    (
        name: string,
        fn: (this: MochaContext, ctx: ExistingContext, done: Done) => ValidDoneReturnTypes
    ): MochaTest;
    // eslint-disable-next-line @typescript-eslint/unified-signatures -- Separate overloads type each callback's parameters, which a union of callbacks leaves untyped
    (name: string, fn: (this: MochaContext, ctx: ExistingContext) => unknown): MochaTest;
}
export interface ContextualTest<ExistingContext extends object>
    extends ExclusiveContextualTest<ExistingContext> {
    skip: ExclusiveContextualTest<ExistingContext>;
    only: ExclusiveContextualTest<ExistingContext>;
}

export interface ExclusiveEntrypointTest {
    (name: string, fn: (this: MochaContext, done: Done) => ValidDoneReturnTypes): MochaTest;
    // eslint-disable-next-line @typescript-eslint/unified-signatures -- Separate overloads type each callback's parameters, which a union of callbacks leaves untyped
    (name: string, fn: (this: MochaContext) => unknown): MochaTest;
}
export interface EntrypointTest extends ExclusiveEntrypointTest {
    skip: ExclusiveEntrypointTest;
    only: ExclusiveEntrypointTest;
}

// After Each

export interface ContextualAfterEachHook<ExistingContext extends object>
    extends GenericContextualHook {
    <AdditionalContext extends AllowableAdditionalContext>(
        fn: (
            this: MochaContext,
            ctx: ExistingContext,
            done: Done
        ) => AdditionalContext & CheckedAdditionalContext<AdditionalContext>
    ): AfterEachChain<ExistingContext, AdditionalContext>;
    <AdditionalContext extends AllowableAdditionalContext>(
        name: string,
        fn: (
            this: MochaContext,
            ctx: ExistingContext,
            done: Done
        ) => AdditionalContext & CheckedAdditionalContext<AdditionalContext>
    ): AfterEachChain<ExistingContext, AdditionalContext>;
}
export interface AfterEachChain<
    ExistingContext extends object,
    AdditionalContext extends AllowableAdditionalContext,
> {
    afterEach: ContextualAfterEachHook<MergeContext<ExistingContext, Awaited<AdditionalContext>>>;
    teardown: ContextualAfterEachHook<MergeContext<ExistingContext, Awaited<AdditionalContext>>>;
}
export interface EntrypointAfterEachHook {
    <AdditionalContext extends AllowableAdditionalContext>(
        fn: (
            this: MochaContext,
            done: Done
        ) => AdditionalContext & CheckedAdditionalContext<AdditionalContext>
    ): AfterEachChain<EmptyContext, AdditionalContext>;
    <AdditionalContext extends AllowableAdditionalContext>(
        name: string,
        fn: (
            this: MochaContext,
            done: Done
        ) => AdditionalContext & CheckedAdditionalContext<AdditionalContext>
    ): AfterEachChain<EmptyContext, AdditionalContext>;
}

// After

export interface ContextualAfterHook<ExistingContext extends object> extends GenericContextualHook {
    <AdditionalContext extends AllowableAdditionalContext>(
        fn: (
            this: MochaContext,
            ctx: ExistingContext,
            done: Done
        ) => AdditionalContext & CheckedAdditionalContext<AdditionalContext>
    ): AfterChain<ExistingContext, AdditionalContext>;
    <AdditionalContext extends AllowableAdditionalContext>(
        name: string,
        fn: (
            this: MochaContext,
            ctx: ExistingContext,
            done: Done
        ) => AdditionalContext & CheckedAdditionalContext<AdditionalContext>
    ): AfterChain<ExistingContext, AdditionalContext>;
}
export interface AfterChain<
    ExistingContext extends object,
    AdditionalContext extends AllowableAdditionalContext,
> {
    after: ContextualAfterHook<MergeContext<ExistingContext, Awaited<AdditionalContext>>>;
    suiteTeardown: ContextualAfterHook<MergeContext<ExistingContext, Awaited<AdditionalContext>>>;
}
export interface EntrypointAfterHook {
    <AdditionalContext extends AllowableAdditionalContext>(
        fn: (
            this: MochaContext,
            done: Done
        ) => AdditionalContext & CheckedAdditionalContext<AdditionalContext>
    ): AfterChain<EmptyContext, AdditionalContext>;
    <AdditionalContext extends AllowableAdditionalContext>(
        name: string,
        fn: (
            this: MochaContext,
            done: Done
        ) => AdditionalContext & CheckedAdditionalContext<AdditionalContext>
    ): AfterChain<EmptyContext, AdditionalContext>;
}

// Before Each

export interface ContextualBeforeEachHook<ExistingContext extends object>
    extends GenericContextualHook {
    <AdditionalContext extends AllowableAdditionalContext>(
        fn: (
            this: MochaContext,
            ctx: ExistingContext,
            done: Done
        ) => AdditionalContext & CheckedAdditionalContext<AdditionalContext>
    ): BeforeEachChain<ExistingContext, AdditionalContext>;
    <AdditionalContext extends AllowableAdditionalContext>(
        name: string,
        fn: (
            this: MochaContext,
            ctx: ExistingContext,
            done: Done
        ) => AdditionalContext & CheckedAdditionalContext<AdditionalContext>
    ): BeforeEachChain<ExistingContext, AdditionalContext>;
}
export interface BeforeEachChain<
    ExistingContext extends object,
    AdditionalContext extends AllowableAdditionalContext,
> extends AfterEachChain<ExistingContext, AdditionalContext> {
    // BeforeEach
    beforeEach: ContextualBeforeEachHook<MergeContext<ExistingContext, Awaited<AdditionalContext>>>;
    setup: ContextualBeforeEachHook<MergeContext<ExistingContext, Awaited<AdditionalContext>>>;

    // Test
    it: ContextualTest<MergeContext<ExistingContext, Awaited<AdditionalContext>>>;
    xit: ExclusiveContextualTest<MergeContext<ExistingContext, Awaited<AdditionalContext>>>;
    specify: ContextualTest<MergeContext<ExistingContext, Awaited<AdditionalContext>>>;
    test: ContextualTest<MergeContext<ExistingContext, Awaited<AdditionalContext>>>;
}
export interface EntrypointBeforeEachHook {
    <AdditionalContext extends AllowableAdditionalContext>(
        fn: (
            this: MochaContext,
            done: Done
        ) => AdditionalContext & CheckedAdditionalContext<AdditionalContext>
    ): BeforeEachChain<EmptyContext, AdditionalContext>;
    <AdditionalContext extends AllowableAdditionalContext>(
        name: string,
        fn: (
            this: MochaContext,
            done: Done
        ) => AdditionalContext & CheckedAdditionalContext<AdditionalContext>
    ): BeforeEachChain<EmptyContext, AdditionalContext>;
}

// Before

export interface ContextualBeforeHook<ExistingContext extends object>
    extends GenericContextualHook {
    <AdditionalContext extends AllowableAdditionalContext>(
        fn: (
            this: MochaContext,
            ctx: ExistingContext,
            done: Done
        ) => AdditionalContext & CheckedAdditionalContext<AdditionalContext>
    ): BeforeChain<ExistingContext, AdditionalContext>;
    <AdditionalContext extends AllowableAdditionalContext>(
        name: string,
        fn: (
            this: MochaContext,
            ctx: ExistingContext,
            done: Done
        ) => AdditionalContext & CheckedAdditionalContext<AdditionalContext>
    ): BeforeChain<ExistingContext, AdditionalContext>;
}
export interface BeforeChain<
    ExistingContext extends object,
    AdditionalContext extends AllowableAdditionalContext,
> extends AfterChain<ExistingContext, AdditionalContext>,
        BeforeEachChain<ExistingContext, AdditionalContext> {
    before: ContextualBeforeHook<MergeContext<ExistingContext, Awaited<AdditionalContext>>>;
    suiteSetup: ContextualBeforeHook<MergeContext<ExistingContext, Awaited<AdditionalContext>>>;
}
export interface EntrypointBeforeHook {
    <AdditionalContext extends AllowableAdditionalContext>(
        fn: (
            this: MochaContext,
            done: Done
        ) => AdditionalContext & CheckedAdditionalContext<AdditionalContext>
    ): BeforeChain<EmptyContext, AdditionalContext>;
    <AdditionalContext extends AllowableAdditionalContext>(
        name: string,
        fn: (
            this: MochaContext,
            done: Done
        ) => AdditionalContext & CheckedAdditionalContext<AdditionalContext>
    ): BeforeChain<EmptyContext, AdditionalContext>;
}

// Suite

declare const invalidInput: unique symbol;
interface InvalidInput<Title extends string> {
    name: string;
    [invalidInput]: Title;
}

export interface ExclusiveContextualSuite {
    (
        title: string,
        fn: (this: MochaSuite) => Promise<unknown>,
        illegalArgs: InvalidInput<'NoAsyncSuite'>
    ): MochaSuite;
    (title: string, fn: (this: MochaSuite) => null | undefined | void): MochaSuite;
}

export interface ContextualSuite extends ExclusiveContextualSuite {
    skip: ExclusiveContextualSuite;
    only: ExclusiveContextualSuite;
}
