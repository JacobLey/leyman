import type { ChainHook } from 'test-chain-core';
import type { FakeKey } from '#test/fixtures/fake-framework.js';
import { suite, test } from 'mocha';
import { expect } from '@leyman/expect';
import { createChain, HookOrderError } from 'test-chain-core';
import { createFakeFramework } from '#test/fixtures/fake-framework.js';

const lockMessage = 'Cannot create new hook/suite/test while executing a hook/test';

suite('framework', () => {
    suite('suite', () => {
        test('Invokes native suite', () => {
            const fake = createFakeFramework();
            const chain = createChain(fake.framework);
            let isInvoked = false;

            chain.suite('suite', () => {
                isInvoked = true;
            });
            chain.suite.only('suite.only', () => {});
            chain.suite.skip('suite.skip', () => {});

            expect(isInvoked).to.equal(true);
            expect(fake.registrations.map(({ method }) => method)).to.deep.equal([
                'suite',
                'suite.only',
                'suite.skip',
            ]);
        });

        test('Binds native this', () => {
            const fake = createFakeFramework();
            const chain = createChain(fake.framework);
            let isInvoked = false;

            chain.suite('suite', function (this: unknown) {
                expect(this).to.deep.equal({ suite: 'suite' });
                isInvoked = true;
            });

            expect(isInvoked).to.equal(true);
        });

        test('Rejects async callbacks', () => {
            const fake = createFakeFramework();
            const chain = createChain(fake.framework);

            expect(() => chain.suite('suite', async () => {})).to.throw(
                TypeError,
                'Suite callback must be synchronous'
            );
        });

        test('Allows async callbacks when supported', async () => {
            const fake = createFakeFramework({ allowAsyncSuites: true });
            const chain = createChain(fake.framework);
            let isInvoked = false;

            const result = chain.suite('suite', async () => {
                isInvoked = true;
            });

            expect(result).to.be.an.instanceOf(Promise);
            await result;
            expect(isInvoked).to.equal(true);
        });
    });

    suite('Lock', () => {
        test('Cannot create suite/hook/test while executing', async () => {
            const fake = createFakeFramework();
            const chain = createChain(fake.framework);

            const root = chain.before('root', () => {});
            chain.test('test', () => {
                expect(() => chain.suite('suite', () => {})).to.throw(Error, lockMessage);
                expect(() => chain.before(() => {})).to.throw(Error, lockMessage);
                expect(() => chain.beforeEach(() => {})).to.throw(Error, lockMessage);
                expect(() => chain.test('inner', () => {})).to.throw(Error, lockMessage);
                expect(() => (root.afterEach as ChainHook)(() => {})).to.throw(Error, lockMessage);
            });

            await fake.run('test');
        });

        test('Lock is released after failure', async () => {
            const fake = createFakeFramework();
            const chain = createChain(fake.framework);

            chain.test('test', () => {
                throw new Error('<ERROR>');
            });
            await expect(fake.run('test')).to.be.rejectedWith(Error, '<ERROR>');

            expect(() => chain.test('next', () => {})).to.not.throw();
        });

        for (const [kind, hanging] of [
            ['promise', async (): Promise<void> => new Promise<void>(() => {})],
            // eslint-disable-next-line @typescript-eslint/no-unused-vars -- Declares (but never calls) done, so test is handled as done-style
            ['done', (_done: () => void): void => {}],
        ] as const) {
            test(`Lock is released when the framework gives up on a ${kind} test`, () => {
                const fake = createFakeFramework();
                const chain = createChain(fake.framework);
                const key: FakeKey = { name: 'hangs' };

                chain.test('hangs', hanging);
                void fake.run('hangs', key, () => {});
                expect(() => chain.test('during', () => {})).to.throw(Error, lockMessage);
                key.isAbandoned = true;

                expect(() => chain.test('next', () => {})).to.not.throw();
            });
        }

        test('A test given up on does not release the lock of the next', async () => {
            const fake = createFakeFramework();
            const chain = createChain(fake.framework);
            const key: FakeKey = { name: 'late' };
            const late = Promise.withResolvers<void>();

            chain.test('late', async () => late.promise);
            const run = fake.run('late', key);
            key.isAbandoned = true;
            chain.test('next', async () => {
                late.resolve();
                await run;
                expect(() => chain.test('inner', () => {})).to.throw(Error, lockMessage);
            });

            await fake.run('next');
        });
    });

    suite('done', () => {
        test('Hooks and tests receive done callback', async () => {
            const fake = createFakeFramework();
            const chain = createChain(fake.framework);
            let seen: unknown;

            const root = chain.before('root', (done: () => void) => {
                setTimeout(done, 1);
                return { a: 1 };
            });
            (root.before as ChainHook)('second', (ctx: object, done: () => void) => {
                seen = ctx;
                done();
            });

            expect(await fake.runWithDone('root')).to.equal(undefined);
            expect(await fake.runWithDone('second')).to.equal(undefined);
            expect(seen).to.deep.equal({ a: 1 });
        });

        test('Forwards errors to done', async () => {
            const fake = createFakeFramework();
            const chain = createChain(fake.framework);
            const error = new Error('<ERROR>');

            chain.test('test', (done: (err?: unknown) => void) => {
                done(error);
            });

            expect(await fake.runWithDone('test')).to.equal(error);
        });

        test('Reports handler failures to done', async () => {
            const fake = createFakeFramework();
            const chain = createChain(fake.framework);

            const root = chain.before('root', () => {});
            (root.before as ChainHook)('second', (_ctx: object, done: () => void) => {
                done();
            });

            expect(await fake.runWithDone('second')).to.be.an.instanceOf(HookOrderError);
        });

        test('Tests returning truthy value fail', async () => {
            const fake = createFakeFramework();
            const chain = createChain(fake.framework);

            // eslint-disable-next-line @typescript-eslint/no-unused-vars -- Declares (but never calls) done, so test is handled as done-style
            chain.test('test', (_done: () => void) => '<value>');

            expect(await fake.runWithDone('test')).to.equal(
                'Test returned truthy value: "<value>"'
            );
        });

        test('Lock is released once, even if done is called multiple times', async () => {
            const fake = createFakeFramework();
            const chain = createChain(fake.framework);

            chain.test('test', (done: () => void) => {
                // eslint-disable-next-line n/callback-return -- Calling `done` twice is the case under test
                done();
                done();
            });
            chain.test('next', () => {
                expect(() => chain.test('inner', () => {})).to.throw(Error, lockMessage);
            });

            await fake.runWithDone('test');
            await fake.run('next');
        });

        test('Arguments are forwarded when done is not supported', async () => {
            const fake = createFakeFramework({ supportsDone: false });
            const chain = createChain(fake.framework);
            let seen: unknown;

            chain.test('test', (a: unknown, b: unknown) => {
                seen = [a, b];
            });

            await fake.run('test', undefined, 1, 2);
            expect(seen).to.deep.equal([1, 2]);
        });
    });
});
