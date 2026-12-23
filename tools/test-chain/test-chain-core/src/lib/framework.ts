import type { Handler, HookRegistrar, TestRegistrar, UserCallback } from './wrappers.js';
import { parseDeclaration } from './wrappers.js';

/**
 * A native test framework method (e.g. Mocha's `before`, Vitest's `test`).
 *
 * Left opaque, as frameworks declare these with many overloads.
 */

export type NativeMethod = (this: any, ...args: any[]) => unknown;

export interface NativeMethodWithModifiers extends NativeMethod {
    only: NativeMethod;
    skip: NativeMethod;
}

/**
 * The native methods of a test framework, that chained methods are built on.
 */
export interface NativeMethods {
    suite: NativeMethodWithModifiers;
    before: NativeMethod;
    beforeEach: NativeMethod;
    test: NativeMethodWithModifiers;
    afterEach: NativeMethod;
    after: NativeMethod;
}

/**
 * Property names that chained hooks are exposed under.
 *
 * Frameworks use different names (and aliases) for the same concepts, e.g. Mocha's `before`/`suiteSetup`
 * vs Vitest's `beforeAll`.
 */
export interface ChainNames {
    before: readonly string[];
    beforeEach: readonly string[];
    test: readonly string[];
    /**
     * Aliases for `test.skip`, e.g. Mocha's `xit`.
     */
    skipTest: readonly string[];
    afterEach: readonly string[];
    after: readonly string[];
}

/**
 * Description of a test framework, that the core chaining logic is built on.
 *
 * @template Key - identity of a test
 */
export interface ChainFramework<Key extends object> {
    methods: NativeMethods;
    /**
     * Identify the currently executing test, given the `this` binding and arguments
     * the framework passed to a native callback.
     */
    currentTest: {
        inHook: (thisArg: unknown, args: unknown[]) => Key;
        inTest: (thisArg: unknown, args: unknown[]) => Key;
    };
    /**
     * Called as a native callback starts, with the `this` binding and arguments the framework passed to it. Returns
     * a check for whether the framework has since moved on from that run.
     *
     * A framework stops waiting for a callback that times out, or that throws outside of its promise or `done`, and
     * such a callback may never settle. The framework is the only one to know.
     */
    trackRun: (thisArg: unknown, args: unknown[]) => () => boolean;
    /**
     * Whether callbacks that declare an extra parameter receive a `done` callback (e.g. Mocha).
     */
    supportsDone: boolean;
    /**
     * Whether suite callbacks may be async (e.g. Vitest), or must be synchronous (e.g. Mocha).
     */
    allowAsyncSuites: boolean;
    names: ChainNames;
}

/**
 * Hooks/tests that haven't settled, each as a check for whether the framework has moved on from it.
 *
 * Hooks/tests/suites declared while one is executing are either silently ignored
 * or rejected by the framework, so reject them up front.
 */
const executing = new Set<() => boolean>();

/**
 * One process may load a file after it ran another, where a hook/test may have been left unsettled. Those don't count
 * as executing.
 *
 * @throws {Error} When a hook/test is executing
 */
export const checkLock = (): void => {
    for (const isOver of executing) {
        if (!isOver()) {
            throw new Error('Cannot create new hook/suite/test while executing a hook/test');
        }
        executing.delete(isOver);
    }
};

/**
 * Convert the core handler into a native framework callback.
 *
 * `done`-style callbacks are detected by arity (consistent with Mocha). Failures must then be reported
 * via `done` rather than a rejected promise, and tests returning a truthy value are a failure. When the handler
 * skips the user's callback, the native callback calls `done` itself.
 *
 * Otherwise the callback declares no parameters, and forwards `arguments` to the user's callback.
 * Some frameworks (e.g. Vitest) parse callback source to detect fixture usage, and reject parameters
 * that are not object destructuring patterns. Declaring none opts out of that detection.
 *
 * The callback never resolves a value, so frameworks (e.g. Vitest) never mistake context
 * returned by a hook for a cleanup function.
 *
 * It has the name of the user's callback, which Mocha reports for a hook without a title.
 *
 * @template Key - identity of a test
 * @param framework - framework description
 * @param cb - callback provided by user
 * @param getKey - identify the currently executing test
 * @param handler - core hook/test logic
 * @param isTest - whether callback is for a test (rather than a hook)
 * @returns callback to register with the framework
 */
const toNativeCallback = <Key extends object>(
    framework: ChainFramework<Key>,
    cb: UserCallback,
    getKey: (thisArg: unknown, args: unknown[]) => Key,
    handler: Handler<Key>,
    isTest: boolean
): NativeMethod => {
    const withName = (nativeCb: NativeMethod): NativeMethod =>
        Object.defineProperty(nativeCb, 'name', { value: cb.name });

    if (framework.supportsDone && cb.length > 1) {
        type Done = (err?: unknown) => void;

        return withName(function (this: unknown, done: Done): void {
            const isOver = framework.trackRun(this, [done]);
            executing.add(isOver);
            const finish: Done = err => {
                executing.delete(isOver);
                done(err);
            };
            let isCalled = false;
            const run = async (): Promise<void> => {
                try {
                    await handler({
                        key: getKey(this, [done]),
                        call: ctx => {
                            isCalled = true;
                            const result: unknown = cb.call(this, ctx, finish);
                            if (isTest && Boolean(result)) {
                                finish(`Test returned truthy value: ${JSON.stringify(result)}`);
                            }
                            return result;
                        },
                    });
                } catch (err) {
                    finish(err);
                    return;
                }
                // A skipped callback never calls `done`, so finish for it
                if (!isCalled) {
                    finish();
                }
            };
            void run();
        });
    }

    return withName(async function (this: unknown): Promise<void> {
        // eslint-disable-next-line prefer-rest-params -- Vitest parses a hook's source for its fixtures, and rejects any parameter that isn't a destructured object
        const args: unknown[] = [...arguments];
        const isOver = framework.trackRun(this, args);
        executing.add(isOver);
        try {
            await handler({
                key: getKey(this, args),
                call: async ctx => cb.call(this, ctx, ...args),
            });
        } finally {
            executing.delete(isOver);
        }
    });
};

export const toHookRegistrar =
    <Key extends object>(framework: ChainFramework<Key>, hook: NativeMethod): HookRegistrar<Key> =>
    ({ cb, withCallback }, handler) =>
        hook(
            ...withCallback(
                toNativeCallback(framework, cb, framework.currentTest.inHook, handler, false)
            )
        );

export const toTestRegistrar =
    <Key extends object>(framework: ChainFramework<Key>, test: NativeMethod): TestRegistrar<Key> =>
    ({ cb, withCallback }, handler) =>
        test(
            ...withCallback(
                toNativeCallback(framework, cb, framework.currentTest.inTest, handler, true)
            )
        );

/**
 * Takes what the framework's own suite does, e.g. a title, options and callback.
 */
type SuiteFn = (title: string, ...args: any[]) => unknown;
export interface ChainSuite extends SuiteFn {
    only: SuiteFn;
    skip: SuiteFn;
}

/**
 * Wrap the native suite method with enforcement that it is never called:
 * - Inside a hook/test
 * - With an async callback, unless the framework supports it
 *   - e.g. Mocha does not respect async suites, and carries on leading to race conditions.
 *
 * @template Key - identity of a test
 * @param framework - framework description
 * @returns wrapped suite method
 */
export const createSuite = <Key extends object>(framework: ChainFramework<Key>): ChainSuite => {
    const { methods, allowAsyncSuites } = framework;
    const withLock =
        (suite: NativeMethod): SuiteFn =>
        (...args) => {
            checkLock();
            const declaration = parseDeclaration(args);
            if (allowAsyncSuites || !declaration) {
                return suite(...args);
            }
            const { cb, withCallback } = declaration;
            return suite(
                ...withCallback(function (this: unknown): void {
                    if (cb.call(this) instanceof Promise) {
                        throw new TypeError('Suite callback must be synchronous');
                    }
                })
            );
        };

    return Object.assign(withLock(methods.suite), {
        only: withLock(methods.suite.only),
        skip: withLock(methods.suite.skip),
    });
};
