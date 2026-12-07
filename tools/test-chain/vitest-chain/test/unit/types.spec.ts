import { beforeAll, beforeEach, describe, test } from 'vitest-chain';

describe('types', () => {
    test('coverage', async () => {
        await import('#internal/lib/types.js');
    });

    // Skipped on purpose: only checks types, as hooks can't be declared inside a test
    test.skip('Hooks must return a plain object', () => {
        // @ts-expect-error
        beforeAll(() => [1]);
        // @ts-expect-error
        beforeEach(async () => new Map<string, number>());
        // @ts-expect-error
        beforeAll(() => ({ a: 1 })).afterAll(() => () => 1);
        // @ts-expect-error
        beforeEach(() => ({ a: 1 })).beforeEach(async () => new Set<number>());
        // @ts-expect-error -- fails at runtime once the promise resolves
        beforeEach(async () => 5);
        const countRows = async (): Promise<number> => 1;
        // @ts-expect-error -- an arrow function without braces returns what its call returns
        beforeAll(async () => ({ a: 1 })).beforeEach(async () => countRows());

        beforeAll(() => ({ fn: () => 1 })).beforeAll(async () => {});
        beforeEach(() => (Math.random() > 0.5 ? { a: 1 } : undefined));
    });

    // Skipped on purpose: only checks types
    test.skip('Tests may return a value, as in Vitest', () => {
        const values = new Set([1]);
        test('Entrypoint', () => values.has(2));
        test('Entrypoint context', ({ task }) => task.name);
        const withList = beforeEach(() => ({ list: [1, 2, 3] }));
        withList.test('Chained', ({ list }) => list.includes(4));
        withList.test.skip('Chained skip', ({ list }, { task }) => [list, task]);
        beforeAll(() => ({ a: 1 })).test('Chained from beforeAll', ({ a }) => values.has(a));
    });
});
