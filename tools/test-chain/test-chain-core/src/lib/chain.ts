import type { ChainFramework, ChainSuite, NativeMethod } from './framework.js';
import type { ContextSource, DeclarationArgs, OneTimeContext, TestRegistrar } from './wrappers.js';
import { checkLock, createSuite, toHookRegistrar, toTestRegistrar } from './framework.js';
import {
    emptyContext,
    emptySource,
    parseDeclaration,
    sameForEveryTest,
    withoutContext,
    wrapAfterHook,
    wrapBeforeHook,
    wrapPerTestHook,
    wrapTest,
} from './wrappers.js';

/**
 * Object of chained hooks/tests, keyed by the framework-specific names in `ChainNames`.
 */
export type Chain = Record<string, unknown>;

/**
 * Takes what the framework's own hook does, e.g. a title, callback and timeout.
 */
export type ChainHook = (...args: any[]) => Chain;

/**
 * Takes what the framework's own test does, e.g. a title, options and callback.
 */
type TestFn = (title: string, ...args: any[]) => unknown;
export interface ChainTest extends TestFn {
    only: TestFn;
    skip: TestFn;
}

export interface ChainEntrypoints {
    suite: ChainSuite;
    before: ChainHook;
    beforeEach: ChainHook;
    test: ChainTest;
    afterEach: ChainHook;
    after: ChainHook;
}

const toChain = (entries: [aliases: readonly string[], value: unknown][]): Chain => {
    const chain: Chain = {};
    for (const [aliases, value] of entries) {
        for (const alias of aliases) {
            chain[alias] = value;
        }
    }
    return chain;
};

/**
 * Entrypoint hooks and tests don't pass a context to their callback.
 *
 * @param args - arguments as declared
 * @returns the arguments, with a callback that ignores the context
 */
const withoutContextArgs = (args: DeclarationArgs): DeclarationArgs => {
    const declaration = parseDeclaration(args);
    return declaration ? declaration.withCallback(withoutContext(declaration.cb)) : args;
};

const entrypointHook =
    (contextualHook: ChainHook): ChainHook =>
    (...args) =>
        contextualHook(...withoutContextArgs(args));

const entrypointTest =
    (contextualTest: TestFn): TestFn =>
    (title, ...args) =>
        contextualTest(title, ...withoutContextArgs(args));

const nameOf = (aliases: readonly string[], fallback: string): string => aliases[0] ?? fallback;

/**
 * Implement context propagation, to create chain-able hooks.
 *
 * Each hook registers itself with the framework and returns an object of hooks/tests
 * that will receive the context it generates.
 *
 * Entrypoint (top level) hooks/tests do not receive a context, as it would always be empty.
 *
 * Returned values are loosely typed. Frameworks are expected to expose their own precise types.
 *
 * @template Key - identity of a test
 * @param framework - description of the test framework
 * @returns entrypoint hooks/tests
 */
export const createChain = <Key extends object>(
    framework: ChainFramework<Key>
): ChainEntrypoints => {
    const { methods, names } = framework;
    // Hooks are named in errors by the framework's first name for their kind (e.g. Vitest's `beforeAll`). An
    // `afterEach` or `after` hook can only be chained from under one of its names, so its fallback never shows.
    const hookName = {
        before: nameOf(names.before, 'before'),
        beforeEach: nameOf(names.beforeEach, 'beforeEach'),
        afterEach: nameOf(names.afterEach, 'afterEach'),
        after: nameOf(names.after, 'after'),
    };
    const before = toHookRegistrar(framework, methods.before);
    const beforeEach = toHookRegistrar(framework, methods.beforeEach);
    const test = toTestRegistrar(framework, methods.test);
    const testOnly = toTestRegistrar(framework, methods.test.only);
    const testSkip = toTestRegistrar(framework, methods.test.skip);
    const afterEach = toHookRegistrar(framework, methods.afterEach);
    const after = toHookRegistrar(framework, methods.after);
    const oneTimeRegistrars = { before, after };

    const contextualTest = (source: ContextSource<Key>): ChainTest => {
        const withRegistrar =
            (method: NativeMethod, registrar: TestRegistrar<Key>): TestFn =>
            (...args) => {
                const declaration = parseDeclaration(args);
                if (!declaration) {
                    // A test still to be written, which the framework reports as such
                    checkLock();
                    return method(...args);
                }
                return wrapTest(checkLock, registrar, source, declaration);
            };
        return Object.assign(withRegistrar(methods.test, test), {
            only: withRegistrar(methods.test.only, testOnly),
            skip: withRegistrar(methods.test.skip, testSkip),
        });
    };

    const contextualAfterEach =
        (source: ContextSource<Key>): ChainHook =>
        (...args) => {
            const merged = wrapPerTestHook(
                checkLock,
                { hook: afterEach, beforeEach },
                hookName.afterEach,
                source,
                args
            );
            return toChain([[names.afterEach, contextualAfterEach(merged)]]);
        };

    const contextualAfter =
        (ctx: OneTimeContext): ChainHook =>
        (...args) => {
            const merged = wrapAfterHook(checkLock, oneTimeRegistrars, hookName.after, ctx, args);
            return toChain([[names.after, contextualAfter(merged)]]);
        };

    const contextualBeforeEach =
        (source: ContextSource<Key>): ChainHook =>
        (...args) => {
            const merged = wrapPerTestHook(
                checkLock,
                { hook: beforeEach, beforeEach: null },
                hookName.beforeEach,
                source,
                args
            );
            const tests = contextualTest(merged);
            return toChain([
                [names.beforeEach, contextualBeforeEach(merged)],
                [names.test, tests],
                [names.skipTest, tests.skip],
                [names.afterEach, contextualAfterEach(merged)],
            ]);
        };

    const contextualBefore =
        (ctx: OneTimeContext): ChainHook =>
        (...args) => {
            const merged = wrapBeforeHook(checkLock, oneTimeRegistrars, hookName.before, ctx, args);
            const forEveryTest = sameForEveryTest(merged);
            const tests = contextualTest(forEveryTest);
            return toChain([
                [names.before, contextualBefore(merged)],
                [names.beforeEach, contextualBeforeEach(forEveryTest)],
                [names.test, tests],
                [names.skipTest, tests.skip],
                [names.afterEach, contextualAfterEach(forEveryTest)],
                [names.after, contextualAfter(merged)],
            ]);
        };

    const tests = contextualTest(emptySource);

    return {
        suite: createSuite(framework),
        before: entrypointHook(contextualBefore(emptyContext)),
        beforeEach: entrypointHook(contextualBeforeEach(emptySource)),
        test: Object.assign(entrypointTest(tests), {
            only: entrypointTest(tests.only),
            skip: entrypointTest(tests.skip),
        }),
        afterEach: entrypointHook(contextualAfterEach(emptySource)),
        after: entrypointHook(contextualAfter(emptyContext)),
    };
};
