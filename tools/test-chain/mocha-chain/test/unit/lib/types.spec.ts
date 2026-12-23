import { before, beforeEach, suite, test } from 'mocha-chain';

suite('types', () => {
    // Skipped on purpose: only checks types, as hooks can't be declared inside a test
    test.skip('Hooks must return a plain object', () => {
        // @ts-expect-error
        before(() => [1]);
        // @ts-expect-error
        beforeEach(async () => new Map<string, number>());
        // @ts-expect-error
        before(() => ({ a: 1 })).after(() => () => 1);
        // @ts-expect-error
        beforeEach(() => ({ a: 1 })).beforeEach(async () => new Set<number>());
        // @ts-expect-error -- fails at runtime once the promise resolves
        beforeEach(async () => 5);
        const countRows = async (): Promise<number> => 1;
        // @ts-expect-error -- an arrow function without braces returns what its call returns
        before(async () => ({ a: 1 })).beforeEach(async () => countRows());

        before(() => ({ fn: () => 1 })).before(async () => {});
        beforeEach(() => (Math.random() > 0.5 ? { a: 1 } : undefined));
    });

    // Skipped on purpose: only checks types
    test.skip('A key returned again has the type returned last', () => {
        beforeEach(() => ({ user: { id: 1, admin: true } }))
            .beforeEach(({ user }) => ({ user: { id: user.id } }))
            // @ts-expect-error -- the last user has none
            .test('Replaced', ({ user }) => user.admin);
        before(() => ({ port: 1 }))
            .before(({ port }) => ({ port: String(port) }))
            .test('Another type', ({ port }) => port.length);
    });

    // Skipped on purpose: only checks types
    test.skip('Tests may return a value, as in Mocha', () => {
        const values = [1];
        test('Entrypoint', () => values.includes(2));
        test.skip('Entrypoint skip', () => values.at(0));
        const withList = beforeEach(() => ({ list: [1, 2, 3] }));
        withList.test('Chained', ({ list }) => list.includes(4));
        withList.test.skip('Chained skip', ({ list }) => list.at(-1));
        before(() => ({ a: 1 })).test('Chained from before', ({ a }) => values.includes(a));

        // @ts-expect-error -- Mocha fails a test that both declares `done` and returns a value
        withList.test('Done and value', (ctx, done) => [ctx, done]);
    });
});
