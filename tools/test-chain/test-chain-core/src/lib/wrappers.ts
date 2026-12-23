import pDefer from 'p-defer';
import { HookOrderError } from './errors.js';
import { mergeContexts, toAdditionalContext } from './merge-context.js';

/**
 * Context of a hook, or `null` when it can't exist: the hook, or a hook it is chained from, failed (or was skipped
 * because one failed).
 *
 * Hooks and tests chained from a `null` context don't run their callback, and pass `null` on. The framework already
 * reports the failure, so they add no error of their own.
 */
export type ChainedContext = object | null;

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
 * It resolves without invoking `call` when the user's callback is skipped, as a hook it is chained from failed.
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
export type HookRegistrar<Key> = (declaration: Declaration, handler: Handler<Key>) => unknown;

/**
 * Registers a test with the underlying framework.
 *
 * Return value is passed through to the caller as-is (e.g. Mocha's `Test` instance).
 *
 * @template Key - identity of a test
 */
export type TestRegistrar<Key> = (declaration: Declaration, handler: Handler<Key>) => unknown;

/**
 * Arguments of a hook or test as declared, with the callback among them. The rest are the framework's own, e.g. its
 * title, or Vitest's options and timeout.
 */
export type DeclarationArgs = readonly unknown[];

/**
 * A hook or test as declared.
 */
export interface Declaration {
    /**
     * Callback provided by the user.
     */
    readonly cb: UserCallback;
    /**
     * Title given, or the name of the callback, as frameworks report it.
     */
    readonly title: string | undefined;
    /**
     * The arguments as declared, with another callback in place of the user's.
     */
    readonly withCallback: (cb: UserCallback) => unknown[];
}

const isCallback = (arg: unknown): arg is UserCallback => typeof arg === 'function';

/**
 * Finds the callback among the arguments of a hook or test.
 *
 * @param args - arguments as declared
 * @returns the declaration, or `null` without a callback, such as a test still to be written
 */
export const parseDeclaration = (args: DeclarationArgs): Declaration | null => {
    const cb = args.find(isCallback);
    if (!cb) {
        return null;
    }
    const title = typeof args[0] === 'string' ? args[0] : cb.name;
    return {
        cb,
        title: title === '' ? undefined : title,
        withCallback: replacement => args.with(args.indexOf(cb), replacement),
    };
};

/**
 * Finds the callback among the arguments of a hook, which always has one.
 *
 * @param args - arguments as declared
 * @returns the declaration
 * @throws {TypeError} without a callback
 */
const parseHook = (args: DeclarationArgs): Declaration => {
    const declaration = parseDeclaration(args);
    if (!declaration) {
        throw new TypeError('A hook must have a callback');
    }
    return declaration;
};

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
        `${hook.label} ${problem}, so its context can't reach this hook or test. Chain from a hook only in the suite that declares it or a suite nested in it (a hook at the top level of a module that several test files import belongs to the first of them to run), and have the test framework run hooks in the order they are declared. The cause shows where the hook is declared.`,
        { cause: hook.declaredAt }
    );

/**
 * Context of the hooks that a per-test hook or test is chained from.
 *
 * @template Key - identity of a test
 */
export interface ContextSource<Key> {
    /**
     * Get the context for the executing test, as the hook or test chained from it starts (looked up synchronously, so
     * that concurrently started hooks observe each other).
     *
     * Rejects with a `HookOrderError` when the hook it comes from is not in scope for the test: it has not run for it, as
     * it is declared in another suite or the framework runs hooks out of order. Waiting instead would wait forever
     * on context that never resolves, or hand over context from another suite.
     *
     * @param key - the executing test
     * @param hasBeforeEachStopped - the test's `beforeEach` hooks stopped at a failure before the asking hook's suite
     * was reached, so a `beforeEach` hook that has not run for the test was skipped, and resolves `null` rather
     * than throwing. A `before` hook that has not run is never skipped for a test that runs, so it still throws.
     */
    readonly forTest: (key: Key, hasBeforeEachStopped: boolean) => Promise<ChainedContext>;
}

/**
 * State of a one-time hook.
 *
 * - `pending`: has not started.
 * - `started`: has started, so its context is (or will be) available, or `null` if it failed.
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
    /**
     * How many times the hook has started. A framework may run the same suites again in one process (Mocha's `run()`
     * called again, as StrykerJS does for every mutant), and then a hook runs once per run.
     */
    readonly runs: number;
    /**
     * Context of the hook's latest run. Never read before the hook starts: whatever is chained from it checks its
     * state first.
     */
    readonly context: Promise<ChainedContext>;
}

type MutableOneTimeContext = { -readonly [K in keyof OneTimeContext]: OneTimeContext[K] };

/**
 * Starts a run of a one-time hook, with a new context, so a run never hands over the context of an earlier one.
 * Called synchronously, before any await, so that hooks executed concurrently can observe it.
 *
 * @param result - context of the hook
 * @returns resolves the context of this run
 */
const startRun = (result: MutableOneTimeContext): ((context: ChainedContext) => void) => {
    const deferred = pDefer<ChainedContext>();
    result.context = deferred.promise;
    result.state = 'started';
    result.runs++;
    return deferred.resolve;
};

/**
 * A one-time hook that has not started.
 *
 * @param hook - description of the hook, for errors
 * @param kind - whether it is a `before` or an `after` hook
 * @returns its context
 */
const pendingRun = (
    hook: HookDescription,
    kind: OneTimeContext['kind']
): MutableOneTimeContext => ({
    hook,
    kind,
    state: 'pending',
    runs: 0,
    // Never read: see `OneTimeContext.context`
    context: Promise.resolve(null),
});

/**
 * Context that entrypoints chain from.
 */
export const emptyContext: OneTimeContext = {
    hook: null,
    kind: 'before',
    state: 'started',
    runs: 1,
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
    forTest: async () => {
        assertRunning(ctx);
        return ctx.context;
    },
});

/**
 * Run a hook's callback with the context it is chained from, and resolve the context it passes on.
 *
 * The context passed on is `null`, without running the callback, when the context chained from is `null`: a hook
 * in the chain failed, so the context the callback is typed to receive doesn't exist, and the framework already
 * reports that failure. It is also `null` when the callback (or getting the context chained from) fails, so that
 * hooks and tests chained from this one don't run either, and add no error of their own.
 *
 * @param call - invokes the user's callback
 * @param existing - gets the context chained from, called synchronously (before any await)
 * @param resolve - resolves the context passed on
 * @rejects whatever the hook (or `existing`) throws
 */
const runHook = async (
    call: (ctx: object) => unknown,
    existing: () => Promise<ChainedContext>,
    resolve: (context: ChainedContext) => void
): Promise<void> => {
    try {
        const existingValue = await existing();
        if (existingValue === null) {
            resolve(null);
            return;
        }
        const additional = toAdditionalContext(await call({ ...existingValue }));
        resolve(await mergeContexts(existingValue, additional));
    } catch (err) {
        resolve(null);
        throw err;
    }
};

/**
 * Register a hook that runs a callback of this package, rather than a user's.
 *
 * @template Key - identity of a test
 * @param registrar - registers the hook with the framework
 * @param fn - callback to run, with the executing test
 */
const registerInternalHook = <Key>(registrar: HookRegistrar<Key>, fn: (key: Key) => void): void => {
    registrar(parseHook([() => {}]), async ({ key, call }) => {
        fn(key);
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
 * @param args - arguments passed to hook
 * @returns merged context between existing and extra context created in this hook
 */
export const wrapBeforeHook = (
    checkLock: () => void,
    registrars: { before: HookRegistrar<unknown>; after: HookRegistrar<unknown> },
    name: string,
    existing: OneTimeContext,
    args: DeclarationArgs
): OneTimeContext => {
    checkLock();

    const declaration = parseHook(args);

    const result = pendingRun(describeHook(name, declaration.title), 'before');

    registrars.before(declaration, async ({ call }) => {
        const resolve = startRun(result);
        await runHook(
            call,
            async () => {
                assertRunning(existing);
                return existing.context;
            },
            resolve
        );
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
 * A one-time hook as a suite that chains an `after` hook from it starts.
 */
interface SuiteStart {
    readonly state: OneTimeState;
    readonly runs: number;
}

const beforeHookProblems: Readonly<Record<OneTimeState, string | null>> = {
    pending: 'had not run when the suite of this hook started',
    started: null,
    finished: 'belongs to a suite that has finished',
};

/**
 * Whether an `after` hook may use the context of the one-time hook it is chained from, given that hook as the `after`
 * hook's suite started, and now.
 *
 * - A `before` hook must have been running as the suite started: declared in this suite or one enclosing it.
 * - An `after` hook must have run since the suite started: declared in this suite or one nested in it, and run first.
 *
 * Without a record of the start of the suite (its `before` hooks stopped at a failure), only the current state is
 * checked: see `contextForAfterHook`.
 *
 * @param existing - context of the hook chained from
 * @param atSuiteStart - that hook when the suite started
 * @returns why the context is out of scope, or `null` when it is in scope
 */
const afterHookProblem = (existing: OneTimeContext, atSuiteStart: SuiteStart): string | null => {
    if (existing.state === 'pending') {
        return 'has not run';
    }
    if (existing.kind === 'after') {
        // Counted in runs rather than read from its state, which an earlier run of the suites left `started`
        return existing.runs > atSuiteStart.runs
            ? null
            : 'ran before the suite of this hook started';
    }
    return beforeHookProblems[atSuiteStart.state];
};

/**
 * Get the context an `after` hook is chained from, as it starts.
 *
 * Without a record of the start of the suite, the suite's `before` hooks stopped at a failure. Then a hook chained
 * from that has run since this hook last did is used as is, so its cleanup still runs. One that has not was skipped by
 * the framework after that failure (as were nested suites), so its context is `null`, rather than an earlier run's.
 *
 * @param existing - context of the hook chained from
 * @param atSuiteStart - that hook when the suite started, if recorded
 * @param runsAtLastRun - how many times that hook had started when this hook last ran, `0` before its first run
 * @returns context of the hook chained from
 * @rejects {HookOrderError} if it is out of scope
 */
const contextForAfterHook = async (
    existing: OneTimeContext,
    atSuiteStart: SuiteStart | null,
    runsAtLastRun: number
): Promise<ChainedContext> => {
    const { hook } = existing;
    if (hook) {
        if (atSuiteStart === null) {
            if (existing.runs === runsAtLastRun) {
                return null;
            }
        } else {
            const problem = afterHookProblem(existing, atSuiteStart);
            if (problem !== null) {
                throw hookOrderError(hook, problem);
            }
        }
    }
    return existing.context;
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
 * @param args - arguments passed to hook
 * @returns merged context between existing and extra context created in this hook
 */
export const wrapAfterHook = (
    checkLock: () => void,
    registrars: { before: HookRegistrar<unknown>; after: HookRegistrar<unknown> },
    name: string,
    existing: OneTimeContext,
    args: DeclarationArgs
): OneTimeContext => {
    checkLock();

    const declaration = parseHook(args);

    const result = pendingRun(describeHook(name, declaration.title), 'after');

    // A `before` hook of the same suite records the hook chained from as the suite starts.
    let atSuiteStart: SuiteStart | null = null;
    if (existing.hook) {
        registerInternalHook(registrars.before, () => {
            atSuiteStart = { state: existing.state, runs: existing.runs };
        });
    }

    let runsAtLastRun = 0;

    registrars.after(declaration, async ({ call }) => {
        const resolve = startRun(result);
        // Taken for this run only: when the suite runs again, a failed `before` hook may keep it from being recorded
        const start = atSuiteStart;
        atSuiteStart = null;
        const runs = runsAtLastRun;
        runsAtLastRun = existing.runs;
        await runHook(call, async () => contextForAfterHook(existing, start, runs), resolve);
    });

    return result;
};

/**
 * BeforeEach/AfterEach hooks run for each test.
 *
 * Therefore the incoming context is mapped by test, and will similarly emit context in a map.
 *
 * If the hook fails, its context is `null` for that test, so hooks chained from it (e.g. `afterEach`) don't run.
 *
 * @template Key - identity of a test
 * @param checkLock - asserts no hook/test is currently executing
 * @param registrars - register hooks with the framework
 * @param registrars.hook - registers the hook itself
 * @param registrars.beforeEach - for an `afterEach` hook, registers a `beforeEach` hook in the same suite, which
 * records that the test's `beforeEach` hooks reached this suite. A `beforeEach` hook chained from that has not run
 * for a test they didn't reach was skipped after a failure, rather than out of scope.
 * @param name - framework's name for the kind of hook
 * @param existing - context generated by previous hooks, by test
 * @param args - arguments passed to hook
 * @returns merged context, by test
 */
export const wrapPerTestHook = <Key>(
    checkLock: () => void,
    registrars: { hook: HookRegistrar<Key>; beforeEach: HookRegistrar<Key> | null },
    name: string,
    existing: ContextSource<Key>,
    args: DeclarationArgs
): ContextSource<Key> => {
    checkLock();

    const declaration = parseHook(args);
    const hook = describeHook(name, declaration.title);

    // A new map is initiated per call to beforeEach/afterEach, and populated as each test executes.
    const testToContext = new WeakMap<object & Key, Promise<ChainedContext>>();

    // Tests whose `beforeEach` hooks reached this suite, or `null` when every test is treated as reached.
    let reached: WeakSet<object & Key> | null = null;
    if (existing !== emptySource && registrars.beforeEach) {
        const reachedTests = new WeakSet<object & Key>();
        registerInternalHook(registrars.beforeEach, key => {
            reachedTests.add(key as object & Key);
        });
        reached = reachedTests;
    }

    registrars.hook(declaration, async ({ key, call }) => {
        // Populate synchronously, before any await, so that downstream hooks always find an entry
        // once this hook has started. This matters for:
        // - `done`-style callbacks, where the framework may move on before the callback has returned
        // - Frameworks that start hooks concurrently
        const deferred = pDefer<ChainedContext>();
        testToContext.set(key as object & Key, deferred.promise);
        await runHook(
            call,
            async () =>
                existing.forTest(key, reached !== null && !reached.has(key as object & Key)),
            deferred.resolve
        );
    });

    return {
        forTest: async (key, hasBeforeEachStopped) => {
            const context = testToContext.get(key as object & Key);
            if (context) {
                return context;
            }
            if (hasBeforeEachStopped) {
                return null;
            }
            throw hookOrderError(hook, 'has not run for this test');
        },
    };
};

/**
 * Tests will load the context of the hooks they are chained from, and pass that onto the provided test callback.
 *
 * @param checkLock - asserts no hook/test is currently executing
 * @param registrar - registers the test with the framework
 * @param existing - context generated by previous hooks, by test
 * @param declaration - the test as declared
 * @returns whatever the framework returns when registering a test
 */
export const wrapTest = <Key>(
    checkLock: () => void,
    registrar: TestRegistrar<Key>,
    existing: ContextSource<Key>,
    declaration: Declaration
): unknown => {
    checkLock();

    return registrar(declaration, async ({ key, call }) => {
        const existingValue = await existing.forTest(key, false);
        // A test chained from a hook that failed doesn't run, as frameworks don't run tests after a hook fails
        if (existingValue !== null) {
            await call({ ...existingValue });
        }
    });
};

/**
 * Hooks/tests that are used as the "entrypoint" (not propagating any context)
 * should not provide the context as a parameter to the callback (for simplicity).
 *
 * Wrap the callback in another that strips out the context.
 *
 * The wrapper reports one more parameter than the original callback, as some frameworks (e.g. Mocha) inspect callback
 * arity to detect `done` usage, and the same name, which Mocha reports.
 *
 * @param cb - callback provided by user, that does not expect a context
 * @returns callback that accepts (and ignores) a leading context parameter
 */
export const withoutContext = (cb: UserCallback): UserCallback => {
    const wrapped = function (this: unknown, _ctx: object, ...args: unknown[]): unknown {
        return cb.apply(this, args);
    };
    Object.defineProperties(wrapped, {
        length: { value: cb.length + 1 },
        name: { value: cb.name },
    });
    return wrapped;
};
