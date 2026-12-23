import type { Suite } from 'mocha';
import type { Chain, ChainHook, ChainTest } from 'test-chain-core';
import type { FakeKey } from '#test/fixtures/fake-framework.js';
import { suite, test } from 'mocha';
import { expect } from '@leyman/expect';
import { createChain, HookContextError, HookOrderError } from 'test-chain-core';
import { createFakeFramework } from '#test/fixtures/fake-framework.js';

const hookOf = (chain: Chain, name: string): ChainHook => chain[name] as ChainHook;
const testOf = (chain: Chain, name: string): ChainTest => chain[name] as ChainTest;

suite('createChain', () => {
    suite('Entrypoints', () => {
        test('Register with native methods', () => {
            const fake = createFakeFramework();
            const chain = createChain(fake.framework);

            chain.before('before', () => {});
            chain.before(() => {});
            chain.beforeEach('beforeEach', () => {});
            chain.test('test', () => {});
            chain.test.only('test.only', () => {});
            chain.test.skip('test.skip', () => {});
            chain.afterEach('afterEach', () => {});
            chain.after('after', () => {});

            expect(
                fake.registrations.map(({ method, title }) => ({ method, title }))
            ).to.deep.equal([
                { method: 'before', title: 'before' },
                // Marks the end of the hook's suite
                { method: 'after', title: undefined },
                { method: 'before', title: undefined },
                { method: 'after', title: undefined },
                { method: 'beforeEach', title: 'beforeEach' },
                { method: 'test', title: 'test' },
                { method: 'test.only', title: 'test.only' },
                { method: 'test.skip', title: 'test.skip' },
                { method: 'afterEach', title: 'afterEach' },
                { method: 'after', title: 'after' },
            ]);
        });

        test('Callbacks do not receive context', async () => {
            const fake = createFakeFramework({ supportsDone: false });
            const chain = createChain(fake.framework);

            const seen: unknown[] = [];
            chain.test('test', function (this: unknown, ...args: unknown[]) {
                seen.push(this, args);
            });
            const key: FakeKey = { name: '<key>' };
            await fake.run('test', key, '<arg>');

            expect(seen).to.deep.equal([{ currentTest: key, test: key }, ['<arg>']]);
        });

        test('Pass on the options of the framework', async () => {
            const fake = createFakeFramework({ allowAsyncSuites: true });
            const chain = createChain(fake.framework);

            const root = chain.before('before', () => ({ a: 1 }), 1);
            hookOf(root, 'beforeEach')('beforeEach', () => {}, 2);
            testOf(root, 'test')('test', { timeout: 3 }, () => {});
            testOf(root, 'test').skip('test.skip', () => {}, 4);
            chain.test('entrypoint', { timeout: 5 }, () => {});
            chain.after('after', () => {}, 6);
            chain.suite.skip('suite', { timeout: 7 }, () => {});

            expect(
                fake.registrations
                    .filter(({ options }) => options.length > 0)
                    .map(({ title, options }) => [title, ...options])
            ).to.deep.equal([
                ['before', 1],
                ['beforeEach', 2],
                ['test', { timeout: 3 }],
                ['test.skip', 4],
                ['entrypoint', { timeout: 5 }],
                ['after', 6],
                ['suite', { timeout: 7 }],
            ]);
        });

        test('Leave tests and suites without a callback to the framework', () => {
            const fake = createFakeFramework();
            const chain = createChain(fake.framework);

            chain.test('entrypoint');
            testOf(
                chain.beforeEach(() => {}),
                'test'
            ).skip('chained');
            chain.suite.skip('suite');

            expect(
                fake.registrations
                    .filter(({ fn }) => (fn as unknown) === undefined)
                    .map(({ method, title }) => ({ method, title }))
            ).to.deep.equal([
                { method: 'test', title: 'entrypoint' },
                { method: 'test.skip', title: 'chained' },
                { method: 'suite.skip', title: 'suite' },
            ]);
        });

        test('Refuse a hook without a callback', () => {
            const chain = createChain(createFakeFramework().framework);

            expect(() => chain.before('before')).to.throw(TypeError, 'A hook must have a callback');
        });

        test('Callbacks keep their name', () => {
            const fake = createFakeFramework();
            const chain = createChain(fake.framework);
            const named = {
                connect: () => {},
                insert: (_ctx: object, done: () => void) => {
                    done();
                },
            };

            const root = chain.before(named.connect);
            hookOf(root, 'beforeEach')(named.insert);

            expect(fake.registrations.map(({ fn }) => fn.name)).to.deep.equal([
                'connect',
                '',
                'insert',
            ]);
        });

        test('Test registration returns framework value', () => {
            const fake = createFakeFramework();
            const chain = createChain(fake.framework);

            expect(chain.test('test', () => {})).to.equal(fake.find('test'));
        });
    });

    suite('before', () => {
        test('Propagates context to chained hooks and tests', async () => {
            const fake = createFakeFramework();
            const chain = createChain(fake.framework);
            const seen: Record<string, unknown> = {};

            const root = chain.before('root', () => ({ a: 1 }));
            expect(Object.keys(root).toSorted((a, b) => a.localeCompare(b))).to.deep.equal([
                'after',
                'afterAll',
                'afterEach',
                'before',
                'beforeAll',
                'beforeEach',
                'it',
                'test',
                'xit',
            ]);
            expect(root.before).to.equal(root.beforeAll);
            expect(root.after).to.equal(root.afterAll);
            expect(root.test).to.equal(root.it);
            expect(root.xit).to.equal(testOf(root, 'test').skip);

            const second = hookOf(root, 'before')('second', (ctx: object) => {
                seen.second = ctx;
                return { b: 2 };
            });
            hookOf(second, 'beforeEach')('beforeEach', (ctx: object) => {
                seen.beforeEach = ctx;
            });
            testOf(second, 'test')('test', (ctx: object) => {
                seen.test = ctx;
            });
            testOf(second, 'test').only('test.only', () => {});
            testOf(second, 'xit')('xit', () => {});
            hookOf(second, 'afterEach')('afterEach', (ctx: object) => {
                seen.afterEach = ctx;
            });
            const after = hookOf(second, 'after')('after', (ctx: object) => {
                seen.after = ctx;
                return { c: 3 };
            });
            hookOf(after, 'after')('lastAfter', (ctx: object) => {
                seen.lastAfter = ctx;
            });

            for (const title of [
                'root',
                'second',
                'beforeEach',
                'test',
                'afterEach',
                'after',
                'lastAfter',
            ]) {
                await fake.run(title);
            }

            expect(seen).to.deep.equal({
                second: { a: 1 },
                beforeEach: { a: 1, b: 2 },
                test: { a: 1, b: 2 },
                afterEach: { a: 1, b: 2 },
                after: { a: 1, b: 2 },
                lastAfter: { a: 1, b: 2, c: 3 },
            });
            expect(fake.find('test.only').method).to.equal('test.only');
            expect(fake.find('xit').method).to.equal('test.skip');
        });

        test('Ignores falsy context, and copies context per hook', async () => {
            const fake = createFakeFramework();
            const chain = createChain(fake.framework);
            let seen: unknown;

            const root = chain.before('root', () => ({ a: 1 }));
            const second = hookOf(root, 'before')('second', (ctx: { a: number }) => {
                ctx.a = 99;
                return null;
            });
            testOf(second, 'test')('test', (ctx: object) => {
                seen = ctx;
            });

            for (const title of ['root', 'second', 'test']) {
                await fake.run(title);
            }

            expect(seen).to.deep.equal({ a: 1 });
        });
    });

    suite('beforeEach', () => {
        test('Context is isolated per test', async () => {
            const fake = createFakeFramework();
            const chain = createChain(fake.framework);
            const seen: Record<string, unknown[]> = { test: [], afterEach: [], lastAfterEach: [] };

            let count = 0;
            const root = chain.beforeEach('root', () => {
                count++;
                return { count };
            });
            expect(Object.keys(root).toSorted((a, b) => a.localeCompare(b))).to.deep.equal([
                'afterEach',
                'beforeEach',
                'it',
                'test',
                'xit',
            ]);

            const nested = hookOf(root, 'beforeEach')('nested', (ctx: { count: number }) => ({
                double: ctx.count * 2,
            }));
            testOf(nested, 'test')('test', (ctx: object) => {
                seen.test!.push(ctx);
            });
            testOf(nested, 'test').skip('test.skip', () => {});
            const afterEach = hookOf(nested, 'afterEach')('afterEach', (ctx: object) => {
                seen.afterEach!.push(ctx);
                return { after: true };
            });
            hookOf(afterEach, 'afterEach')('lastAfterEach', (ctx: object) => {
                seen.lastAfterEach!.push(ctx);
            });

            const first: FakeKey = { name: 'first' };
            const second: FakeKey = { name: 'second' };
            // Interleave tests, to ensure context is looked up by test
            await fake.run('root', first);
            await fake.run('root', second);
            await fake.run('nested', second);
            await fake.run('nested', first);
            await fake.run('test', first);
            await fake.run('test', second);
            await fake.run('afterEach', second);
            await fake.run('afterEach', first);
            await fake.run('lastAfterEach', first);
            await fake.run('lastAfterEach', second);

            expect(seen).to.deep.equal({
                test: [
                    { count: 1, double: 2 },
                    { count: 2, double: 4 },
                ],
                afterEach: [
                    { count: 2, double: 4 },
                    { count: 1, double: 2 },
                ],
                lastAfterEach: [
                    { count: 1, double: 2, after: true },
                    { count: 2, double: 4, after: true },
                ],
            });
            expect(fake.find('test.skip').method).to.equal('test.skip');
        });
    });

    suite('afterEach', () => {
        test('Propagates context to chained afterEach', async () => {
            const fake = createFakeFramework();
            const chain = createChain(fake.framework);
            let seen: unknown;

            const root = chain.afterEach('root', () => ({ a: 1 }));
            expect(Object.keys(root)).to.deep.equal(['afterEach']);
            hookOf(root, 'afterEach')('second', (ctx: object) => {
                seen = ctx;
            });

            await fake.run('root');
            await fake.run('second');

            expect(seen).to.deep.equal({ a: 1 });
        });
    });

    suite('after', () => {
        test('Propagates context to chained after', async () => {
            const fake = createFakeFramework();
            const chain = createChain(fake.framework);
            let seen: unknown;

            const root = chain.after('root', () => ({ a: 1 }));
            expect(Object.keys(root).toSorted((a, b) => a.localeCompare(b))).to.deep.equal([
                'after',
                'afterAll',
            ]);
            hookOf(root, 'after')('second', (ctx: object) => {
                seen = ctx;
            });

            await fake.run('root');
            await fake.run('second');

            expect(seen).to.deep.equal({ a: 1 });
        });
    });

    suite('Failures', () => {
        test('Hooks and tests chained from a failed one-time hook do not run', async () => {
            const fake = createFakeFramework();
            const chain = createChain(fake.framework);
            const error = new Error('<ERROR>');
            const ran: string[] = [];

            const root = chain.before('root', () => ({ a: 1 }));
            const failing = hookOf(root, 'before')('failing', () => {
                throw error;
            });
            hookOf(failing, 'before')('before', () => {
                ran.push('before');
            });
            testOf(failing, 'test')('test', () => {
                ran.push('test');
            });
            hookOf(failing, 'beforeEach')('beforeEach', () => {
                ran.push('beforeEach');
            });
            const after = hookOf(failing, 'after')('after', () => {
                ran.push('after');
                return { b: 2 };
            });
            hookOf(after, 'after')('after after', () => {
                ran.push('after after');
            });
            hookOf(root, 'after')('after root', (ctx: object) => {
                ran.push(`after root ${JSON.stringify(ctx)}`);
            });
            chain.after('unchained', () => {
                ran.push('unchained');
            });
            await fake.run('root');
            const thrown: unknown = await expect(fake.run('failing')).to.be.rejectedWith(Error);
            expect(thrown).to.equal(error);
            for (const title of [
                'before',
                'test',
                'beforeEach',
                'after',
                'after after',
                'after root',
                'unchained',
            ]) {
                await fake.run(title);
            }

            expect(ran).to.deep.equal(['after root {"a":1}', 'unchained']);
        });

        test('Hooks and tests chained from a failed per-test hook do not run', async () => {
            const fake = createFakeFramework();
            const chain = createChain(fake.framework);
            const error = new Error('<ERROR>');
            const ran: string[] = [];

            const root = chain.beforeEach('root', () => ({ a: 1 }));
            const failing = hookOf(root, 'beforeEach')('failing', () => {
                throw error;
            });
            hookOf(failing, 'beforeEach')('beforeEach', () => {
                ran.push('beforeEach');
            });
            testOf(failing, 'test')('test', () => {
                ran.push('test');
            });
            const afterEach = hookOf(failing, 'afterEach')('afterEach', () => {
                ran.push('afterEach');
                return { b: 2 };
            });
            hookOf(afterEach, 'afterEach')('afterEach afterEach', () => {
                ran.push('afterEach afterEach');
            });
            hookOf(root, 'afterEach')('afterEach root', (ctx: object) => {
                ran.push(`afterEach root ${JSON.stringify(ctx)}`);
            });
            chain.afterEach('unchained', () => {
                ran.push('unchained');
            });

            await fake.run('root');
            const thrown: unknown = await expect(fake.run('failing')).to.be.rejectedWith(Error);
            expect(thrown).to.equal(error);
            for (const suiteStart of fake.untitled('beforeEach')) {
                await fake.run(suiteStart);
            }
            for (const title of [
                'beforeEach',
                'test',
                'afterEach',
                'afterEach afterEach',
                'afterEach root',
                'unchained',
            ]) {
                await fake.run(title);
            }

            expect(ran).to.deep.equal(['afterEach root {"a":1}', 'unchained']);
        });

        test('A done-style hook chained from a failed hook finishes without running', async () => {
            const fake = createFakeFramework();
            const chain = createChain(fake.framework);
            let hasRun = false;

            const failing = chain.before('failing', () => {
                throw new Error('<ERROR>');
            });
            hookOf(failing, 'after')('after', (_ctx: object, done: () => void) => {
                hasRun = true;
                done();
            });

            await expect(fake.run('failing')).to.be.rejectedWith(Error, '<ERROR>');
            expect(await fake.runWithDone('after')).to.equal(undefined);
            expect(hasRun).to.equal(false);
        });

        test('Failure of a per-test hook is per test', async () => {
            const fake = createFakeFramework();
            const chain = createChain(fake.framework);
            const seen: unknown[] = [];

            const root = chain.beforeEach('root', function (this: { currentTest: FakeKey }) {
                if (this.currentTest.name === 'fails') {
                    throw new Error('<ERROR>');
                }
                return { a: 1 };
            });
            hookOf(root, 'afterEach')('afterEach', (ctx: object) => {
                seen.push(ctx);
            });

            const passes: FakeKey = { name: 'passes' };
            const fails: FakeKey = { name: 'fails' };
            await fake.run('root', passes);
            await expect(fake.run('root', fails)).to.be.rejectedWith(Error, '<ERROR>');
            await fake.run('afterEach', fails);
            await fake.run('afterEach', passes);

            expect(seen).to.deep.equal([{ a: 1 }]);
        });

        test('Hook returns a value that is not a plain object', async () => {
            class Client {
                readonly #connected = true;

                public isConnected(): boolean {
                    return this.#connected;
                }
            }
            const fake = createFakeFramework();
            const chain = createChain(fake.framework);
            let seen: unknown;

            const root = chain.before('root', () => ({ a: 1 }));
            hookOf(root, 'before')('class', () => new Client());
            hookOf(root, 'before')('array', async () => [1]);
            hookOf(root, 'before')('function', () => () => 1);
            hookOf(root, 'before')('prototype', () => Object.create({ b: 2 }) as object);
            hookOf(root, 'before')('number', () => 5);
            const nullPrototype = hookOf(root, 'before')('null prototype', () =>
                Object.assign(Object.create(null) as object, { b: 2 })
            );
            hookOf(nullPrototype, 'before')('after null prototype', (ctx: object) => {
                seen = ctx;
            });

            await fake.run('root');
            await expect(fake.run('class')).to.be.rejectedWith(
                HookContextError,
                'Hook returned an instance of Client, but must return a plain object'
            );
            await expect(fake.run('array')).to.be.rejectedWith(
                HookContextError,
                'returned an array'
            );
            await expect(fake.run('function')).to.be.rejectedWith(
                HookContextError,
                'returned a function'
            );
            await expect(fake.run('prototype')).to.be.rejectedWith(
                HookContextError,
                'returned an object with a prototype'
            );
            await expect(fake.run('number')).to.be.rejectedWith(
                HookContextError,
                'returned a number'
            );
            await fake.run('null prototype');
            await fake.run('after null prototype');
            expect(seen).to.deep.equal({ a: 1, b: 2 });
        });

        test('Per-test hook returns a value that is not a plain object', async () => {
            const fake = createFakeFramework();
            const chain = createChain(fake.framework);
            let seen: unknown;

            const root = chain.beforeEach('root', () => ({ a: 1 }));
            const failing = hookOf(root, 'beforeEach')('failing', () => new Map([['b', 2]]));
            hookOf(failing, 'afterEach')('afterEach', (ctx: object) => {
                seen = ctx;
            });

            await fake.run('root');
            await expect(fake.run('failing')).to.be.rejectedWith(
                HookContextError,
                'returned an instance of Map'
            );
            await fake.run('afterEach');
            // Chained from a hook that failed
            expect(seen).to.equal(undefined);
        });

        test('One-time hook executed out of order', async () => {
            const fake = createFakeFramework();
            const chain = createChain(fake.framework);

            const root = chain.before('root', () => ({ a: 1 }));
            const second = hookOf(root, 'before')('second', () => {});
            let hasThirdRun = false;
            hookOf(second, 'before')('third', () => {
                hasThirdRun = true;
            });

            await expect(fake.run('second')).to.be.rejectedWith(HookOrderError);
            // Chained from a hook that failed, so it doesn't run, rather than wait for the context of `second`
            await fake.run('third');
            expect(hasThirdRun).to.equal(false);
        });

        test('Per-test hook executed out of order', async () => {
            const fake = createFakeFramework();
            const chain = createChain(fake.framework);

            const root = chain.beforeEach('root', () => ({ a: 1 }));
            const second = hookOf(root, 'beforeEach')('second', () => {});
            hookOf(root, 'afterEach')('afterEach', () => {});
            let hasAfterSecondRun = false;
            hookOf(second, 'afterEach')('afterSecond', () => {
                hasAfterSecondRun = true;
            });

            await fake.run('root', { name: 'other' });
            for (const suiteStart of fake.untitled('beforeEach')) {
                await fake.run(suiteStart);
            }
            await expect(fake.run('afterEach')).to.be.rejectedWith(HookOrderError);
            await expect(fake.run('second')).to.be.rejectedWith(HookOrderError);
            // Chained from a hook that failed, so it doesn't run, rather than wait for the context of `second`
            await fake.run('afterSecond');
            expect(hasAfterSecondRun).to.equal(false);
        });
    });

    suite('Hook out of scope', function (this: Suite) {
        // Out of scope fails rather than waiting for context that never resolves, so fail fast if it ever waits
        this.timeout(100);

        /**
         * Expect the promise to reject with a `HookOrderError` that names the hook, with a cause created where the
         * hook is declared.
         *
         * @param promise - result of running a hook or test
         * @param label - label of the hook chained from
         * @param problem - why its context is out of scope
         */
        const expectOutOfScope = async (
            promise: unknown,
            label: string,
            problem: string
        ): Promise<void> => {
            const error: unknown = await expect(promise).to.be.rejectedWith(
                HookOrderError,
                `${label} ${problem}, so its context can't reach this hook or test.`
            );
            const { cause } = error as Error;
            expect(cause).to.be.an.instanceOf(Error);
            expect((cause as Error).message).to.equal(`${label} is declared here`);
            expect((cause as Error).stack).to.contain('chain.spec');
        };

        test('Test chained from a per-test hook that has not run for it', async () => {
            const fake = createFakeFramework();
            const chain = createChain(fake.framework);

            const inner = chain.beforeEach('inner', () => ({ a: 1 }));
            testOf(inner, 'test')('test', () => {});

            await fake.run('inner', { name: 'nested test' });
            await expectOutOfScope(
                fake.run('test', { name: 'parent test' }),
                'beforeEach hook "inner"',
                'has not run for this test'
            );
        });

        suite('afterEach chained from a per-test hook that has not run for the test', () => {
            test('When the beforeEach hooks of the test reached its suite', async () => {
                const fake = createFakeFramework();
                const chain = createChain(fake.framework);

                const inner = chain.beforeEach('inner', () => ({ a: 1 }));
                hookOf(inner, 'afterEach')('afterEach', () => {});
                const [suiteStart] = fake.untitled('beforeEach');

                await fake.run(suiteStart!);
                await expectOutOfScope(
                    fake.run('afterEach'),
                    'beforeEach hook "inner"',
                    'has not run for this test'
                );
            });

            test('Does not run when the beforeEach hooks of the test stopped', async () => {
                const fake = createFakeFramework();
                const chain = createChain(fake.framework);
                const ran: string[] = [];

                const inner = chain.beforeEach('inner', () => ({ a: 1 }));
                const afterEach = hookOf(inner, 'afterEach')('afterEach', () => {
                    ran.push('afterEach');
                });
                hookOf(afterEach, 'afterEach')('afterEach afterEach', () => {
                    ran.push('afterEach afterEach');
                });

                // An earlier `beforeEach` hook failed, so neither `inner` nor the start of the suite ran
                await fake.run('afterEach');
                await fake.run('afterEach afterEach');

                expect(ran).to.deep.equal([]);
            });
        });

        test('Names a hook without a title after its callback', async () => {
            const fake = createFakeFramework();
            const connect = (): void => {};
            const root = createChain(fake.framework).before(connect);
            testOf(root, 'test')('test', () => {});

            await expectOutOfScope(fake.run('test'), 'before hook "connect"', 'has not run');
        });

        test('Hooks and tests chained from a before hook whose suite has finished', async () => {
            const fake = createFakeFramework();
            const chain = createChain(fake.framework);

            const root = chain.before('root', () => ({ a: 1 }));
            testOf(root, 'test')('test', () => {});
            hookOf(root, 'beforeEach')('beforeEach', () => {});
            hookOf(root, 'afterEach')('afterEach', () => {});
            hookOf(root, 'before')('before', () => {});

            await fake.run('root');
            const [endOfSuite] = fake.untitled('after');
            await fake.run(endOfSuite!);

            for (const title of ['test', 'beforeEach', 'afterEach', 'before']) {
                await expectOutOfScope(
                    fake.run(title),
                    'before hook "root"',
                    'belongs to a suite that has finished'
                );
            }
        });

        test('Test chained from a before hook that has not run', async () => {
            const fake = createFakeFramework();
            const chain = createChain(fake.framework);

            const root = chain.before('root', () => ({ a: 1 }));
            testOf(root, 'test')('test', () => {});

            // The end of the suite does not mark a hook that never started as finished
            const [endOfSuite] = fake.untitled('after');
            await fake.run(endOfSuite!);
            await expectOutOfScope(fake.run('test'), 'before hook "root"', 'has not run');
        });

        suite('Hooks are named by the canonical name when the framework has none', () => {
            test('before', async () => {
                const fake = createFakeFramework();
                const chain = createChain({
                    ...fake.framework,
                    names: { ...fake.framework.names, before: [] },
                });

                const root = chain.before(() => ({ a: 1 }));
                testOf(root, 'test')('test', () => {});

                await expectOutOfScope(fake.run('test'), 'before hook', 'has not run');
            });

            test('beforeEach', async () => {
                const fake = createFakeFramework();
                const chain = createChain({
                    ...fake.framework,
                    names: { ...fake.framework.names, beforeEach: [] },
                });

                const root = chain.beforeEach(() => ({ a: 1 }));
                testOf(root, 'test')('test', () => {});

                await expectOutOfScope(
                    fake.run('test'),
                    'beforeEach hook',
                    'has not run for this test'
                );
            });
        });

        suite('after chained from a before hook', () => {
            test('In the same suite, after the end of the suite is marked', async () => {
                const fake = createFakeFramework();
                const chain = createChain(fake.framework);
                let seen: unknown;

                const root = chain.before('root', () => ({ a: 1 }));
                hookOf(root, 'after')('after', (ctx: object) => {
                    seen = ctx;
                });
                const [endOfSuite] = fake.untitled('after');
                const [suiteStart] = fake.untitled('before');

                await fake.run('root');
                await fake.run(suiteStart!);
                await fake.run(endOfSuite!);
                await fake.run('after');

                expect(seen).to.deep.equal({ a: 1 });
            });

            test('In a suite that started after its suite finished', async () => {
                const fake = createFakeFramework();
                const chain = createChain(fake.framework);

                const root = chain.before('root', () => ({ a: 1 }));
                hookOf(root, 'after')('after', () => {});
                const [endOfSuite] = fake.untitled('after');
                const [suiteStart] = fake.untitled('before');

                await fake.run('root');
                await fake.run(endOfSuite!);
                await fake.run(suiteStart!);
                await expectOutOfScope(
                    fake.run('after'),
                    'before hook "root"',
                    'belongs to a suite that has finished'
                );
            });

            test('In a suite that started before it ran', async () => {
                const fake = createFakeFramework();
                const chain = createChain(fake.framework);

                const root = chain.before('root', () => ({ a: 1 }));
                hookOf(root, 'after')('after', () => {});
                const [suiteStart] = fake.untitled('before');

                await fake.run(suiteStart!);
                await fake.run('root');
                await expectOutOfScope(
                    fake.run('after'),
                    'before hook "root"',
                    'had not run when the suite of this hook started'
                );
            });

            test('Hook that has not run', async () => {
                const fake = createFakeFramework();
                const chain = createChain(fake.framework);

                const root = chain.before('root', () => ({ a: 1 }));
                hookOf(root, 'after')('after', () => {});
                const [suiteStart] = fake.untitled('before');

                await fake.run(suiteStart!);
                await expectOutOfScope(fake.run('after'), 'before hook "root"', 'has not run');
            });

            test('Does not run when the suite stopped before the hook ran', async () => {
                const fake = createFakeFramework();
                const chain = createChain(fake.framework);
                const ran: string[] = [];

                const root = chain.before('root', () => ({ a: 1 }));
                const after = hookOf(root, 'after')('after', () => {
                    ran.push('after');
                });
                hookOf(after, 'after')('after after', () => {
                    ran.push('after after');
                });

                // An earlier `before` hook failed, so neither `root` nor the start of the suite ran
                await fake.run('after');
                await fake.run('after after');

                expect(ran).to.deep.equal([]);
            });

            test('Still runs when the suite stopped before recording its start', async () => {
                const fake = createFakeFramework();
                const chain = createChain(fake.framework);
                let seen: unknown;

                const root = chain.before('root', () => ({ a: 1 }));
                hookOf(root, 'after')('after', (ctx: object) => {
                    seen = ctx;
                });
                const [endOfSuite] = fake.untitled('after');

                await fake.run('root');
                await fake.run(endOfSuite!);
                await fake.run('after');

                expect(seen).to.deep.equal({ a: 1 });
            });
        });

        suite('after chained from an after hook', () => {
            test('Declared in the same suite', async () => {
                const fake = createFakeFramework();
                const chain = createChain(fake.framework);
                let seen: unknown;

                const root = chain.after('root', () => ({ a: 1 }));
                hookOf(root, 'after')('second', (ctx: object) => {
                    seen = ctx;
                });
                const [suiteStart] = fake.untitled('before');

                await fake.run(suiteStart!);
                await fake.run('root');
                await fake.run('second');

                expect(seen).to.deep.equal({ a: 1 });
            });

            test('Does not run when the hook was skipped', async () => {
                const fake = createFakeFramework();
                const chain = createChain(fake.framework);
                let hasRun = false;

                const root = chain.after('root', () => ({ a: 1 }));
                hookOf(root, 'after')('second', () => {
                    hasRun = true;
                });

                // A `before` hook of the suite failed, so the framework skipped the nested suite of `root`
                await fake.run('second');

                expect(hasRun).to.equal(false);
            });

            test('In a suite that started after it ran', async () => {
                const fake = createFakeFramework();
                const chain = createChain(fake.framework);

                const root = chain.after('root', () => ({ a: 1 }));
                hookOf(root, 'after')('second', () => {});
                const [suiteStart] = fake.untitled('before');

                await fake.run('root');
                await fake.run(suiteStart!);
                await expectOutOfScope(
                    fake.run('second'),
                    'after hook "root"',
                    'ran before the suite of this hook started'
                );
            });
        });
    });

    // Mocha runs the same suites again when `run()` is called again, as StrykerJS does for every mutant
    suite('Suites run again in one process', () => {
        test('Hooks and tests chained from a before hook get the context of its latest run', async () => {
            const fake = createFakeFramework();
            const chain = createChain(fake.framework);
            let runs = 0;
            const seen: unknown[] = [];

            const root = chain.before('root', () => {
                runs++;
                return { run: runs };
            });
            testOf(root, 'test')('test', (ctx: object) => {
                seen.push(ctx);
            });
            hookOf(root, 'after')('after', (ctx: object) => {
                seen.push(ctx);
            });
            const [endOfSuite] = fake.untitled('after');
            const [suiteStart] = fake.untitled('before');
            const runSuite = async (): Promise<void> => {
                await fake.run('root');
                await fake.run(suiteStart!);
                await fake.run('test');
                await fake.run(endOfSuite!);
                await fake.run('after');
            };

            await runSuite();
            await runSuite();

            expect(seen).to.deep.equal([{ run: 1 }, { run: 1 }, { run: 2 }, { run: 2 }]);
        });

        test('An after hook does not clean up an earlier run of a before hook the suite skipped', async () => {
            const fake = createFakeFramework();
            const chain = createChain(fake.framework);
            const seen: unknown[] = [];

            const root = chain.before('root', () => ({ a: 1 }));
            hookOf(root, 'after')('after', (ctx: object) => {
                seen.push(ctx);
            });
            const [endOfSuite] = fake.untitled('after');
            const [suiteStart] = fake.untitled('before');

            await fake.run('root');
            await fake.run(suiteStart!);
            await fake.run(endOfSuite!);
            await fake.run('after');
            // Run again: an earlier `before` hook of the suite failed, so neither `root` nor the start of the suite ran
            await fake.run(endOfSuite!);
            await fake.run('after');

            expect(seen).to.deep.equal([{ a: 1 }]);
        });

        test('An after hook chained from an after hook stays in scope', async () => {
            const fake = createFakeFramework();
            const chain = createChain(fake.framework);
            let runs = 0;
            const seen: unknown[] = [];

            const root = chain.after('root', () => {
                runs++;
                return { run: runs };
            });
            hookOf(root, 'after')('second', (ctx: object) => {
                seen.push(ctx);
            });
            const [suiteStart] = fake.untitled('before');
            const runSuite = async (): Promise<void> => {
                await fake.run(suiteStart!);
                await fake.run('root');
                await fake.run('second');
            };

            await runSuite();
            await runSuite();

            expect(seen).to.deep.equal([{ run: 1 }, { run: 2 }]);
        });

        test('An after hook does not get the context of an earlier run when its suite stops', async () => {
            const fake = createFakeFramework();
            const chain = createChain(fake.framework);
            const seen: unknown[] = [];

            const root = chain.after('root', () => ({ a: 1 }));
            hookOf(root, 'after')('second', (ctx: object) => {
                seen.push(ctx);
            });
            const [suiteStart] = fake.untitled('before');

            await fake.run(suiteStart!);
            await fake.run('root');
            await fake.run('second');
            // Run again: a `before` hook of the suite failed, so neither its start nor `root` ran
            await fake.run('second');

            expect(seen).to.deep.equal([{ a: 1 }]);
        });
    });
});
