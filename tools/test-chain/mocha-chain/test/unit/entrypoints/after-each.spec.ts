import { expectTypeOf } from 'expect-type';
import * as mocha from 'mocha';
import { expect } from '@leyman/expect';
import { afterEach, suite, teardown } from 'mocha-chain';

const order: number[] = [];

suite('afterEach', () => {
    let isActiveTest = false;

    suite('Inside a suite', function (this) {
        this.retries(2);

        let shouldFail = true;
        mocha.test('Fails first time', done => {
            isActiveTest = false;
            const isShouldFail = shouldFail;
            shouldFail = false;
            // eslint-disable-next-line leyman/no-conditional-in-test -- Fails only on its first try, so Mocha retries it
            done(isShouldFail ? new Error('<ERROR>') : null);
        });

        suite('Inside another suite', () => {
            const compareTest = mocha.test('afterEach is teardown', () => {
                isActiveTest = true;
                expect(afterEach).to.equal(teardown);
                expectTypeOf(afterEach).toEqualTypeOf(teardown);
            });

            mocha.after('After runs after _all_ afterEach', () => {
                expect(order).to.deep.equal([1, 2, 3, 4, 5, 6, 7, 8, 9]);
                order.push(10);
            });

            afterEach(function (this) {
                expect(order).to.deep.equal([]);
                order.push(1);

                expectTypeOf(this).toEqualTypeOf<mocha.Context>();
                expect(this.retries()).to.equal(2);
                expect(this.currentTest).to.equal(compareTest);
            });
        });

        const contextualAfterEach = afterEach(function (this) {
            if (isActiveTest) {
                expect(order).to.deep.equal([1]);
                order.push(2);
            }

            expect(this.retries()).to.equal(2);

            return { abc: 123 };
        });

        mocha.teardown(() => {
            if (!isActiveTest) {
                return;
            }

            expect(order).to.deep.equal([1, 2]);
            order.push(3);
        });

        const mergedContextualAfterEach = contextualAfterEach.teardown(async (ctx, done) => {
            expect(ctx).to.deep.equal({ abc: 123 });
            expectTypeOf(ctx).toEqualTypeOf<{
                abc: number;
            }>();
            Object.assign(ctx, { ignored: [] });
            expect(contextualAfterEach.afterEach).to.equal(contextualAfterEach.teardown);
            expectTypeOf(contextualAfterEach.afterEach).toEqualTypeOf(contextualAfterEach.teardown);

            setTimeout(() => {
                if (isActiveTest) {
                    expect(order).to.deep.equal([1, 2, 3]);
                    order.push(4);
                }
                done();
            }, 10);

            return { efg: true } as const;
        });

        contextualAfterEach.teardown('Contextual teardown', (ctx, done) => {
            expect(ctx).to.deep.equal({ abc: 123 });
            expectTypeOf(ctx).toEqualTypeOf<{
                abc: number;
            }>();

            if (isActiveTest) {
                expect(order).to.deep.equal([1, 2, 3, 4]);
                order.push(5);
            }

            done();
        });

        mergedContextualAfterEach.afterEach(async ctx => {
            expect(ctx).to.deep.equal({ abc: 123, efg: true });
            expectTypeOf(ctx).toEqualTypeOf<{
                abc: number;
                readonly efg: true;
            }>();

            if (!isActiveTest) {
                return;
            }

            expect(order).to.deep.equal([1, 2, 3, 4, 5]);
            order.push(6);
        });
    });

    mocha.after('Mocha enforced after completion', () => {
        expect(order).to.deep.equal([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
    });

    afterEach('afterEach with a title', async done => {
        if (isActiveTest) {
            expect(order).to.deep.equal([1, 2, 3, 4, 5, 6]);
            order.push(7);
        }

        done();
    }).teardown(ctx => {
        expect(ctx).to.deep.equal({});
        expectTypeOf(ctx).toEqualTypeOf({});

        if (!isActiveTest) {
            return;
        }

        expect(order).to.deep.equal([1, 2, 3, 4, 5, 6, 7]);
        order.push(8);
    });

    mocha.afterEach('Mocha enforced afterEach completion', () => {
        if (!isActiveTest) {
            return;
        }

        expect(order).to.deep.equal([1, 2, 3, 4, 5, 6, 7, 8]);
        order.push(9);
    });
});
