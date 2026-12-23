import type { ChainFramework, NativeMethod, NativeMethodWithModifiers } from 'test-chain-core';

/**
 * Identity of a test in the fake framework.
 */
export interface FakeKey {
    name: string;
    /**
     * Whether the framework gave up on the test, as when it times out.
     */
    isAbandoned?: boolean;
}

export interface Registration {
    method: string;
    title: string | undefined;
    fn: NativeMethod;
    /**
     * Arguments besides the title and callback.
     */
    options: unknown[];
}

export interface FakeFramework {
    framework: ChainFramework<FakeKey>;
    registrations: Registration[];
    /**
     * Find the (only) registration with the provided title.
     */
    find: (title: string) => Registration;
    /**
     * Registrations of the method without a title, in order, such as the hooks registered internally.
     */
    untitled: (method: string) => Registration[];
    /**
     * Execute a registered callback (found by title) as the framework would, for the provided test.
     */
    run: (title: string | Registration, key?: FakeKey, ...args: unknown[]) => unknown;
    /**
     * Execute a registered `done`-style callback, resolving with whatever `done` was called with.
     */
    runWithDone: (title: string, key?: FakeKey) => Promise<unknown>;
}

/**
 * Minimal test framework, that records registrations rather than executing them.
 *
 * Tests then drive execution manually, which allows asserting on ordering and failure behavior
 * independent of any real framework.
 *
 * @param options - framework capabilities
 * @param options.supportsDone - whether `done` callbacks are supported
 * @param options.allowAsyncSuites - whether suite callbacks may be async
 * @returns framework description, plus helpers to inspect and execute registrations
 */
export const createFakeFramework = ({
    supportsDone = true,
    allowAsyncSuites = false,
}: {
    supportsDone?: boolean;
    allowAsyncSuites?: boolean;
} = {}): FakeFramework => {
    const registrations: Registration[] = [];

    const record =
        (method: string): NativeMethod =>
        (...args: unknown[]) => {
            const fn = args.find(arg => typeof arg === 'function') as NativeMethod;
            const title = args.find(arg => typeof arg === 'string');
            const options = args.filter(arg => arg !== fn && arg !== title);
            const registration = { title, method, fn, options };
            registrations.push(registration);
            return registration;
        };
    const withModifiers = (method: string, native: NativeMethod): NativeMethodWithModifiers =>
        Object.assign(native, {
            only: record(`${method}.only`),
            skip: record(`${method}.skip`),
        });

    const suite: NativeMethod = (title: string, cb: () => unknown) => {
        registrations.push({ title, method: 'suite', fn: cb, options: [] });
        return cb.call({ suite: title });
    };

    const find = (title: string): Registration => {
        const matches = registrations.filter(registration => registration.title === title);
        if (matches.length !== 1) {
            throw new Error(`Expected exactly one registration titled ${title}`);
        }
        return matches[0]!;
    };

    const defaultKey: FakeKey = { name: '<default>' };

    return {
        registrations,
        find,
        framework: {
            supportsDone,
            allowAsyncSuites,
            methods: {
                suite: withModifiers('suite', suite),
                before: record('before'),
                beforeEach: record('beforeEach'),
                test: withModifiers('test', record('test')),
                afterEach: record('afterEach'),
                after: record('after'),
            },
            currentTest: {
                inHook: thisArg => (thisArg as { currentTest: FakeKey }).currentTest,
                inTest: thisArg => (thisArg as { test: FakeKey }).test,
            },
            trackRun: thisArg => () =>
                (thisArg as { currentTest: FakeKey }).currentTest.isAbandoned === true,
            names: {
                before: ['before', 'beforeAll'],
                beforeEach: ['beforeEach'],
                test: ['test', 'it'],
                skipTest: ['xit'],
                afterEach: ['afterEach'],
                after: ['after', 'afterAll'],
            },
        },
        untitled: method =>
            registrations.filter(
                registration => registration.method === method && registration.title === undefined
            ),
        run: (title, key = defaultKey, ...args) =>
            (typeof title === 'string' ? find(title) : title).fn.call(
                { currentTest: key, test: key },
                ...args
            ),
        runWithDone: async (title, key = defaultKey) =>
            new Promise(resolve => {
                find(title).fn.call({ currentTest: key, test: key }, resolve);
            }),
    };
};
