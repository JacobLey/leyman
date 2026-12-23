import type {
    Done,
    Func,
    Hook,
    HookFunction,
    Context as MochaContext,
    Suite,
    SuiteFunction,
    TestFunction,
} from 'mocha';
import type { MochaMethods } from '#internal/lib/mocha-chain.js';
import * as mocha from 'mocha';
import { match, mock, stub, verifyAndRestore } from 'sinon';
import { expect } from '@leyman/expect';
import { after, afterEach, HookContextError, HookOrderError, suite, test } from 'mocha-chain';
import { createMochaChain } from '#internal/lib/mocha-chain.js';

suite('Failure cases', () => {
    const fakeCurrentTest = new mocha.Test('fake');
    const fakeContext = Object.assign(new mocha.Context(), { currentTest: fakeCurrentTest });
    // As Mocha does before it calls a hook or test
    fakeContext.runnable(fakeCurrentTest);
    const defaultBaseSuite = (_title: string, cb: (this: Suite) => void) => {
        const suiteContext = new mocha.Suite('fake');
        cb.call(suiteContext);
        return suiteContext;
    };
    const defaultSuite = Object.assign(defaultBaseSuite, {
        skip: defaultBaseSuite,
        only: defaultBaseSuite,
    }) as SuiteFunction;
    const defaultHook: HookFunction<Hook> = (...args) => {
        const cb = [...args].pop() as Func;
        cb.call(fakeContext, () => {});
        return new mocha.Hook('fake', () => {});
    };
    const defaultBaseTest = (_title: string, cb: Func) => {
        const context = Object.assign(new mocha.Context(), { test: fakeCurrentTest });
        cb.call(context.runnable(fakeCurrentTest), () => {});
        return {};
    };
    const defaultTest = Object.assign(defaultBaseTest, {
        skip: defaultBaseTest,
        only: defaultBaseTest,
    }) as TestFunction;

    const defaultMethods: MochaMethods = {
        suite: defaultSuite,
        before: defaultHook,
        beforeEach: defaultHook,
        test: defaultTest,
        afterEach: defaultHook,
        after: defaultHook,
    };

    suite('Test failure', () => {
        mocha.test('Test with done returns truthy', done => {
            const stubDone = stub();
            const fakeBaseTest = (_title: string, cb: Func) => {
                cb.call(fakeContext, stubDone as Done);
            };

            stubDone.withArgs().returns(null);
            stubDone.withArgs(match.string).callsFake(arg => {
                expect(arg).to.equal('Test returned truthy value: true');
                done();
            });

            const fakeTest = createMochaChain({
                ...defaultMethods,
                test: Object.assign(fakeBaseTest, {
                    skip: fakeBaseTest,
                    only: fakeBaseTest,
                }) as TestFunction,
            }).test;

            fakeTest('Will return true', (doneCb): false => {
                doneCb();

                return true as false;
            });
        });

        mocha.test('Test with done throws an error', done => {
            const mockDone = mock();
            const fakeBaseTest = (_title: string, cb: Func) => {
                cb.call(fakeContext, mockDone as Done);
            };

            mockDone.withArgs(match(err => err instanceof Error)).callsFake(arg => {
                expect(arg).to.be.an.instanceOf(Error).that.contains({
                    message: '<ERROR>',
                });
                done();
            });

            const fakeTest = createMochaChain({
                ...defaultMethods,
                test: Object.assign(fakeBaseTest, {
                    skip: fakeBaseTest,
                    only: fakeBaseTest,
                }) as TestFunction,
            }).test;

            fakeTest('Will return true', doneCb => {
                if (Math.random()) {
                    throw new Error('<ERROR>');
                }
                doneCb();
            });
        });

        test('Test declared inside a test', () => {
            // eslint-disable-next-line sonarjs/assertions-in-tests -- Only declared to check that it throws
            expect(() => test('This will never run', () => {}))
                .to.throw(Error)
                .that.contains({
                    message: 'Cannot create new hook/suite/test while executing a hook/test',
                });
        });
    });

    suite('Hooks failure', () => {
        mocha.test('One-time hook with done throws an error', done => {
            const mockDone = mock();
            const fakeHook = (cb: Func) => {
                cb.call(fakeContext, mockDone as Done);
                return new mocha.Hook('fake', () => {});
            };

            mockDone.withArgs(match(err => err instanceof Error)).callsFake(arg => {
                expect(arg).to.be.an.instanceOf(Error).that.contains({
                    message: '<ERROR>',
                });
                done();
            });

            const customBefore = createMochaChain({
                ...defaultMethods,
                before: fakeHook as HookFunction<Hook>,
            }).before;

            customBefore(doneCb => {
                if (Math.random()) {
                    throw new Error('<ERROR>');
                }
                doneCb();
            });
        });

        mocha.test('Per-test hook with done throws an error', done => {
            const mockDone = mock();
            const fakeHook = (cb: Func) => {
                cb.call(fakeContext, mockDone as Done);
            };

            mockDone.withArgs(match(err => err instanceof Error)).callsFake(arg => {
                expect(arg).to.be.an.instanceOf(Error).that.contains({
                    message: '<ERROR>',
                });
                done();
            });

            const customBeforeEach = createMochaChain({
                ...defaultMethods,
                beforeEach: fakeHook as HookFunction<Hook>,
            }).beforeEach;

            customBeforeEach(doneCb => {
                if (Math.random()) {
                    throw new Error('<ERROR>');
                }
                doneCb();
            });
        });

        after('Test declared inside a hook', () => {
            // eslint-disable-next-line sonarjs/assertions-in-tests -- Only declared to check that it throws
            expect(() => test('This will never run', () => {})).to.throw(
                Error,
                'Cannot create new hook/suite/test while executing a hook/test'
            );
        });
    });

    suite('Recorded hooks', () => {
        /**
         * Fake mocha methods that record callbacks, so tests can control execution order.
         *
         * @returns recorded callbacks and chain built on fake methods
         */
        const createRecordingChain = () => {
            type Recorded = (this: MochaContext) => Promise<void>;

            const registered = {
                before: [] as Recorded[],
                beforeEach: [] as Recorded[],
                afterEach: [] as Recorded[],
                after: [] as Recorded[],
            };
            const record = (name: keyof typeof registered) =>
                ((cb: Recorded) => {
                    registered[name].push(cb);
                }) as HookFunction<Hook>;
            const chain = createMochaChain({
                ...defaultMethods,
                before: record('before'),
                beforeEach: record('beforeEach'),
                afterEach: record('afterEach'),
                after: record('after'),
            });
            return { registered, chain };
        };

        suite('Hooks executed out of order', () => {
            const message = 'hook has not run';

            mocha.test('afterEach', async () => {
                const { registered, chain } = createRecordingChain();
                chain.afterEach(() => ({ abc: 123 })).afterEach(() => {});

                const [first, second] = registered.afterEach;
                const [suiteStart] = registered.beforeEach;

                await suiteStart!.call(fakeContext);
                await expect(second!.call(fakeContext)).to.be.rejectedWith(HookOrderError, message);
                await first!.call(fakeContext);
            });

            mocha.test('after', async () => {
                const { registered, chain } = createRecordingChain();
                chain.after(() => ({ abc: 123 })).after(() => {});

                const [first, second] = registered.after;
                const [suiteStart] = registered.before;

                await suiteStart!.call(fakeContext);
                await expect(second!.call(fakeContext)).to.be.rejectedWith(HookOrderError, message);
                await first!.call(fakeContext);
            });
        });

        mocha.test('Hook returns a class instance', async () => {
            const { registered, chain } = createRecordingChain();
            chain.beforeEach(() => new URL('https://example.com'));

            await expect(registered.beforeEach[0]!.call(fakeContext)).to.be.rejectedWith(
                HookContextError,
                'Hook returned an instance of URL'
            );
        });

        suite('Hooks chained from a failed hook do not run', () => {
            mocha.test('beforeEach', async () => {
                const { registered, chain } = createRecordingChain();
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

                const [first, second] = registered.beforeEach;
                await first!.call(fakeContext);
                const thrown: unknown = await expect(second!.call(fakeContext)).to.be.rejected;
                expect(thrown).to.have.property('message').that.includes('<ERROR>');
                for (const hook of registered.afterEach) {
                    await hook.call(fakeContext);
                }

                expect(teardownContexts).to.deep.equal({ succeeded: { abc: 123 } });
            });

            mocha.test('before', async () => {
                const { registered, chain } = createRecordingChain();
                const teardownContexts: Record<string, object> = {};
                const withAbc = chain.before(() => ({ abc: 123 }));
                withAbc
                    .before(() => {
                        throw new Error('<ERROR>');
                    })
                    .after(ctx => {
                        teardownContexts.failed = ctx;
                    });
                withAbc.after(ctx => {
                    teardownContexts.succeeded = ctx;
                });

                const [first, second] = registered.before;
                await first!.call(fakeContext);
                const thrown: unknown = await expect(second!.call(fakeContext)).to.be.rejected;
                expect(thrown).to.have.property('message').that.includes('<ERROR>');
                // The `before` hooks stopped at the failure, so the internal ones that record the start of the suite
                // don't run
                for (const hook of registered.after) {
                    await hook.call(fakeContext);
                }

                expect(teardownContexts).to.deep.equal({ succeeded: { abc: 123 } });
            });
        });
    });

    afterEach(() => {
        verifyAndRestore();
    });
});
