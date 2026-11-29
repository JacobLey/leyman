import pDefer from 'p-defer';
import { HookOrderError } from './errors.js';
import { mergeContexts, toAdditionalContext } from './merge-context.js';

/**
 * Callback provided by the end user to a hook or test.
 *
 * Its real signature (e.g. `this` binding, `done` callbacks, framework context parameters)
 * is only known to the framework adapter, so it is left opaque here.
 */

export type UserCallback = (this: any, ...args: any[]) => unknown;

/**
 * Framework-agnostic view of a single hook/test execution.
 *
 * @template Key - identity of a test
 */
export interface Invocation<Key> {
    /**
     * Identity of the currently executing test.
     *
     * Used to propagate per-test context from `beforeEach` hooks to tests and `afterEach` hooks.
     * Irrelevant for one-time hooks (`before`/`after`).
     */
    readonly key: Key;
    /**
     * Invoke the user's callback with the propagated context,
     * plus whatever framework-specific arguments/bindings the adapter supplies.
     */
    readonly call: (ctx: object) => unknown;
}

/**
 * Core logic to execute when the framework runs a hook/test.
 *
 * @template Key - identity of a test
 */
export type Handler<Key> = (invocation: Invocation<Key>) => Promise<void>;

/**
 * Registers a hook with the underlying framework.
 *
 * The adapter is responsible for creating a native callback that invokes `handler`,
 * and for reporting any failure of `handler` to the framework.
 *
 * @template Key - identity of a test
 */
export type HookRegistrar<Key> = (
    title: string | undefined,
    cb: UserCallback,
    handler: Handler<Key>
) => unknown;

/**
 * Registers a test with the underlying framework.
 *
 * Return value is passed through to the caller as-is (e.g. Mocha's `Test` instance).
 *
 * @template Key - identity of a test
 */
export type TestRegistrar<Key> = (
    title: string,
    cb: UserCallback,
    handler: Handler<Key>
) => unknown;

export type HookArgs = [string, UserCallback] | [UserCallback];

const parseHookArgs = (args: HookArgs): [string | undefined, UserCallback] =>
    args.length === 1 ? [undefined, args[0]] : args;

/**
 * A hook that context is chained from, described for a `HookOrderError`.
 */
export interface HookDescription {
    /**
     * The kind of hook (under the framework's first name for it) and its title, e.g. `beforeAll hook "connect"`.
     */
    readonly label: string;
    /**
     * Created where the hook is declared, so that its stack shows where.
     */
    readonly declaredAt: Error;
}

/**
 * Describe a hook as it is declared.
 *
 * @param name - framework's name for the kind of hook
 * @param title - title of the hook, if any
 * @returns description of the hook
 */
export const describeHook = (name: string, title: string | undefined): HookDescription => {
    const label = title === undefined ? `${name} hook` : `${name} hook "${title}"`;
    return { label, declaredAt: new Error(`${label} is declared here`) };
};

const hookOrderError = (hook: HookDescription, problem: string): HookOrderError =>
    new HookOrderError(
        `${hook.label} ${problem}, so its context can't reach this hook or test. Chain from a hook only in the suite that declares it or a suite nested in it, and have the test framework run hooks in the order they are declared. The cause shows where the hook is declared.`,
        { cause: hook.declaredAt }
    );

/**
 * Context of the hooks that a per-test hook or test is chained from.
 *
 * @template Key - identity of a test
 */
export interface ContextSource<Key> {
    /**
     * Get the context for the executing test, as the hook or test chained from it starts (synchronously, so that
     * concurrently started hooks observe each other).
     *
     * Throws a `HookOrderError` when the hook it comes from is not in scope for the test: it has not run for it, as
     * it is declared in another suite or the framework runs hooks out of order. Waiting instead would wait forever
     * on context that never resolves, or hand over context from another suite.
     */
    readonly forTest: (key: Key) => Promise<object>;
}

/**
 * State of a one-time hook.
 *
 * - `pending`: has not started.
 * - `started`: has started, so its context is (or will be) available.
 * - `finished`: a `before` hook whose suite has finished, so its context is out of scope for hooks and tests that run
 *   later. It is set by an `after` hook registered with it in the same suite.
 */
export type OneTimeState = 'finished' | 'pending' | 'started';

/**
 * Context produced by a one-time hook.
 *
 * Its state is tracked so that chained hooks and tests can detect that they execute where it is not in scope, which
 * would otherwise wait forever on a context that never resolves, or hand over a context from another suite.
 */
export interface OneTimeContext {
    /**
     * The hook that produces it, or `null` for the empty context that entrypoints chain from, which is in scope
     * everywhere.
     */
    readonly hook: HookDescription | null;
    readonly kind: 'after' | 'before';
    readonly state: OneTimeState;
    readonly context: Promise<object>;
}

/**
 * Context that entrypoints chain from.
 */
export const emptyContext: OneTimeContext = {
    hook: null,
    kind: 'before',
    state: 'started',
    context: Promise.resolve({}),
};

/**
 * Context that entrypoint per-test hooks and tests chain from.
 */
export const emptySource: ContextSource<unknown> = {
    forTest: async () => emptyContext.context,
};

/**
 * Hooks and tests that run before a suite's `after` hooks can only use the context of a `before` hook that is running:
 * it has started, and its suite (which then encloses theirs) has not finished.
 *
 * @param existing - context of the `before` hook chained from
 * @throws {HookOrderError} if it is not running
 */
const assertRunning = (existing: OneTimeContext): void => {
    if (existing.hook && existing.state !== 'started') {
        throw hookOrderError(
            existing.hook,
            existing.state === 'pending' ? 'has not run' : 'belongs to a suite that has finished'
        );
    }
};

/**
 * Every test sees the same context from a one-time hook, while it is in scope.
 *
 * @param ctx - context of a `before` hook
 * @returns context of the hook for every test
 */
export const sameForEveryTest = (ctx: OneTimeContext): ContextSource<unknown> => ({
    // eslint-disable-next-line @typescript-eslint/promise-function-async -- Throws synchronously, so that a per-test hook chained from it never records an entry
    forTest: () => {
        assertRunning(ctx);
        return ctx.context;
    },
});

/**
 * Run a one-time hook, resolving its additional context.
 *
 * If the hook fails, downstream hooks (e.g. `after`) still receive the incoming context.
 *
 * @param call - invokes the user's callback
 * @param existing - context generated by previous hooks
 * @param resolve - resolves the additional context
 * @rejects whatever the hook throws
 */
const runOneTimeHook = async (
    call: (ctx: object) => unknown,
    existing: OneTimeContext,
    resolve: (additional: object | undefined) => void
): Promise<void> => {
    try {
        resolve(toAdditionalContext(await call({ ...(await existing.context) })));
    } catch (err) {
        resolve(undefined);
        throw err;
    }
};

/**
 * Register a hook that runs a callback of this package, rather than a user's.
 *
 * @param registrar - registers the hook with the framework
 * @param fn - callback to run
 */
const registerInternalHook = (registrar: HookRegistrar<unknown>, fn: () => void): void => {
    registrar(undefined, fn, async ({ call }) => {
        await call({});
    });
};

/**
 * Before hooks run only once in the lifecycle of tests.
 *
 * Therefore the incoming context is a single promise, and it will emit a single promise.
 *
 * @param checkLock - asserts no hook/test is currently executing
 * @param registrars - register hooks with the framework
 * @param registrars.before - registers a `before` hook
 * @param registrars.after - registers an `after` hook
 * @param name - framework's name for a `before` hook
 * @param existing - context generated by previous hooks
 * @param args - arguments passed to hook, optionally with a title and callback
 * @returns merged context between existing and extra context created in this hook
 */
export const wrapBeforeHook = (
    checkLock: () => void,
    registrars: { before: HookRegistrar<unknown>; after: HookRegistrar<unknown> },
    name: string,
    existing: OneTimeContext,
    args: HookArgs
): OneTimeContext => {
    checkLock();

    const [title, cb] = parseHookArgs(args);

    const deferred = pDefer<object | undefined>();
    const result: { -readonly [K in keyof OneTimeContext]: OneTimeContext[K] } = {
        hook: describeHook(name, title),
        kind: 'before',
        state: 'pending',
        context: mergeContexts(existing.context, deferred.promise),
    };

    registrars.before(title, cb, async ({ call }) => {
        // Still pending when this throws, so hooks chained from this one fail too, rather than wait for its context
        assertRunning(existing);
        // Set synchronously, before any await, so that hooks executed concurrently can observe it.
        result.state = 'started';
        await runOneTimeHook(call, existing, deferred.resolve);
    });

    // The suite's `after` hooks run once all of its tests (and nested suites) have, so this marks the context out of
    // scope for whatever runs later, such as a sibling suite. `after` hooks chained from this one may run after it,
    // so they check the state at the start of their suite instead (see `wrapAfterHook`).
    registerInternalHook(registrars.after, () => {
        if (result.state === 'started') {
            result.state = 'finished';
        }
    });

    return result;
};

/**
 * Whether an `after` hook may use the context of the one-time hook it is chained from, given that hook's state when
 * the `after` hook's suite started, and now.
 *
 * - A `before` hook must have been running as the suite started: declared in this suite or one enclosing it.
 * - An `after` hook must have been pending as the suite started, and have run since: declared in this suite or one
 *   nested in it, and run first.
 *
 * Without a state at the start of the suite (its `before` hooks stopped at a failure), only the current state is
 * checked, so cleanup still runs.
 *
 * @param existing - context of the hook chained from
 * @param atSuiteStart - state of that hook when the suite started, if known
 * @returns why the context is out of scope, or `null` when it is in scope
 */
const beforeHookProblems: Readonly<Record<OneTimeState, string | null>> = {
    pending: 'had not run when the suite of this hook started',
    started: null,
    finished: 'belongs to a suite that has finished',
};

const afterHookProblem = (
    existing: OneTimeContext,
    atSuiteStart: OneTimeState | undefined
): string | null => {
    if (existing.state === 'pending') {
        return 'has not run';
    }
    if (atSuiteStart === undefined) {
        return null;
    }
    if (existing.kind === 'after') {
        return atSuiteStart === 'pending' ? null : 'ran before the suite of this hook started';
    }
    return beforeHookProblems[atSuiteStart];
};

/**
 * After hooks run only once in the lifecycle of tests.
 *
 * Therefore the incoming context is a single promise, and it will emit a single promise.
 *
 * @param checkLock - asserts no hook/test is currently executing
 * @param registrars - register hooks with the framework
 * @param registrars.before - registers a `before` hook
 * @param registrars.after - registers an `after` hook
 * @param name - framework's name for an `after` hook
 * @param existing - context generated by previous hooks
 * @param args - arguments passed to hook, optionally with a title and callback
 * @returns merged context between existing and extra context created in this hook
 */
export const wrapAfterHook = (
    checkLock: () => void,
    registrars: { before: HookRegistrar<unknown>; after: HookRegistrar<unknown> },
    name: string,
    existing: OneTimeContext,
    args: HookArgs
): OneTimeContext => {
    checkLock();

    const [title, cb] = parseHookArgs(args);

    const deferred = pDefer<object | undefined>();
    const result: { -readonly [K in keyof OneTimeContext]: OneTimeContext[K] } = {
        hook: describeHook(name, title),
        kind: 'after',
        state: 'pending',
        context: mergeContexts(existing.context, deferred.promise),
    };

    // A `before` hook of the same suite records the state of the hook chained from as the suite starts.
    let atSuiteStart: OneTimeState | undefined;
    const { hook } = existing;
    if (hook) {
        registerInternalHook(registrars.before, () => {
            atSuiteStart = existing.state;
        });
    }

    registrars.after(title, cb, async ({ call }) => {
        if (hook) {
            const problem = afterHookProblem(existing, atSuiteStart);
            if (problem !== null) {
                // Still pending when this throws, so hooks chained from this one fail too, rather than wait for its
                // context
                throw hookOrderError(hook, problem);
            }
        }
        // Set synchronously, before any await, so that hooks executed concurrently can observe it.
        result.state = 'started';
        await runOneTimeHook(call, existing, deferred.resolve);
    });

    return result;
};

/**
 * BeforeEach/AfterEach hooks run for each test.
 *
 * Therefore the incoming context is mapped by test, and will similarly emit context in a map.
 *
 * If the hook fails, downstream hooks (e.g. `afterEach`) still receive the incoming context.
 *
 * @template Key - identity of a test
 * @param checkLock - asserts no hook/test is currently executing
 * @param registrar - registers the hook with the framework
 * @param name - framework's name for the kind of hook
 * @param existing - context generated by previous hooks, by test
 * @param args - arguments passed to hook, optionally with a title and callback
 * @returns merged context, by test
 */
export const wrapPerTestHook = <Key>(
    checkLock: () => void,
    registrar: HookRegistrar<Key>,
    name: string,
    existing: ContextSource<Key>,
    args: HookArgs
): ContextSource<Key> => {
    checkLock();

    const [title, cb] = parseHookArgs(args);
    const hook = describeHook(name, title);

    // A new map is initiated per call to beforeEach/afterEach, and populated as each test executes.
    const testToContext = new WeakMap<object & Key, Promise<object>>();

    registrar(title, cb, async ({ key, call }) => {
        // Populate synchronously, before any await, so that downstream hooks always find an entry
        // once this hook has started. This matters for:
        // - `done`-style callbacks, where the framework may move on before the callback has returned
        // - Frameworks that start hooks concurrently
        // When this throws there is no entry, so hooks chained from this one fail too, rather than wait for its context
        const existingContext = existing.forTest(key);
        const deferred = pDefer<object>();
        testToContext.set(key as object & Key, deferred.promise);

        const existingValue = await existingContext;
        try {
            const additional = toAdditionalContext(await call({ ...existingValue }));
            deferred.resolve(await mergeContexts(existingValue, additional));
        } catch (err) {
            deferred.resolve(existingValue);
            throw err;
        }
    });

    return {
        // eslint-disable-next-line @typescript-eslint/promise-function-async -- Throws synchronously, so that a per-test hook chained from it never records an entry
        forTest: key => {
            const context = testToContext.get(key as object & Key);
            if (!context) {
                throw hookOrderError(hook, 'has not run for this test');
            }
            return context;
        },
    };
};

/**
 * Tests will load the context of the hooks they are chained from, and pass that onto the provided test callback.
 *
 * @param checkLock - asserts no hook/test is currently executing
 * @param registrar - registers the test with the framework
 * @param existing - context generated by previous hooks, by test
 * @param title - name of test
 * @param cb - test callback provided by user
 * @returns whatever the framework returns when registering a test
 */
export const wrapTest = <Key>(
    checkLock: () => void,
    registrar: TestRegistrar<Key>,
    existing: ContextSource<Key>,
    title: string,
    cb: UserCallback
): unknown => {
    checkLock();

    return registrar(title, cb, async ({ key, call }) => {
        const existingValue = await existing.forTest(key);
        await call({ ...existingValue });
    });
};

/**
 * Hooks/tests that are used as the "entrypoint" (not propagating any context)
 * should not provide the context as a parameter to the callback (for simplicity).
 *
 * Wrap the callback in another that strips out the context.
 *
 * The wrapper reports one more parameter than the original callback,
 * as some frameworks (e.g. Mocha) inspect callback arity to detect `done` usage.
 *
 * @param cb - callback provided by user, that does not expect a context
 * @returns callback that accepts (and ignores) a leading context parameter
 */
export const withoutContext = (cb: UserCallback): UserCallback => {
    const wrapped = function (this: unknown, _ctx: object, ...args: unknown[]): unknown {
        return cb.apply(this, args);
    };
    Object.defineProperty(wrapped, 'length', { value: cb.length + 1 });
    return wrapped;
};
