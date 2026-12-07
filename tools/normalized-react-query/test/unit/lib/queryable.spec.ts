import { CancelledError, QueryClient } from '@tanstack/react-query';
import { assert, expect } from '@leyman/expect';
import { beforeEach, suite } from 'mocha-chain';
import { resource } from 'normalized-react-query';
import { delayImmediate } from '#test/data/utils.js';

suite('queryable', () => {
    const context = beforeEach(() => {
        const client = new QueryClient({
            defaultOptions: {
                queries: {
                    staleTime: Infinity,
                },
            },
        });
        return {
            client,
        };
    });

    suite('getKey', () => {
        context.test('Returns a literal key', () => {
            const literal = resource<void, number>({ key: ['literal'], queryFn: () => 1 });

            expect(literal.getKey()).to.deep.equal(['literal']);
        });
    });

    suite('Acts only on the query of its params', () => {
        // Keys of params that extend each other: a filter that isn't exact matches both
        const treeContext = context.beforeEach(() => {
            const calls: string[] = [];
            const tree = resource({
                key: (path: readonly string[]) => ['tree', ...path],
                queryFn: async ({ params }) => {
                    await delayImmediate();
                    const joined = params.join('/');
                    calls.push(joined);
                    return joined;
                },
            });
            return { calls, tree };
        });

        treeContext.test('invalidateQuery', async ({ client, tree }) => {
            tree.populate(client, ['a'], '<a>');
            tree.populate(client, ['a', 'b'], '<a/b>');

            await tree.invalidateQuery(client, ['a']);

            expect(tree.getQueryState(client, ['a'])?.isInvalidated).to.equal(true);
            expect(tree.getQueryState(client, ['a', 'b'])?.isInvalidated).to.equal(false);
        });

        treeContext.test('refetchQuery', async ({ calls, client, tree }) => {
            // Populated queries have no `queryFn` to refetch with
            await tree.query(client, ['a']);
            await tree.query(client, ['a', 'b']);

            await tree.refetchQuery(client, ['a']);

            expect(calls).to.deep.equal(['a', 'a/b', 'a']);
        });

        treeContext.test('cancelQuery', async ({ client, tree }) => {
            const parent = tree.query(client, ['a']);
            const child = tree.query(client, ['a', 'b']);

            await tree.cancelQuery(client, ['a']);

            await expect(parent).to.be.rejectedWith(CancelledError);
            expect(await child).to.equal('a/b');
        });

        treeContext.test('removeQuery', async ({ client, tree }) => {
            tree.populate(client, ['a'], '<a>');
            tree.populate(client, ['a', 'b'], '<a/b>');

            tree.removeQuery(client, ['a']);

            expect(tree.hasState(client, ['a'])).to.equal(false);
            expect(tree.getQueryData(client, ['a', 'b'])).to.equal('<a/b>');
        });

        treeContext.test('resetQuery', async ({ client, tree }) => {
            tree.populate(client, ['a'], '<a>');
            tree.populate(client, ['a', 'b'], '<a/b>');

            await tree.resetQuery(client, ['a']);

            expect(tree.hasData(client, ['a'])).to.equal(false);
            expect(tree.getQueryData(client, ['a', 'b'])).to.equal('<a/b>');
        });

        treeContext.test('isFetching', async ({ client, tree }) => {
            const child = tree.query(client, ['a', 'b']);

            expect(tree.isFetching(client, ['a'])).to.equal(false);
            expect(tree.isFetching(client, ['a', 'b'])).to.equal(true);
            await child;
        });

        treeContext.test('getCachedQuery', async ({ client, tree }) => {
            tree.populate(client, ['a', 'b'], '<a/b>');

            expect(tree.getCachedQuery(client, ['a'])).to.equal(undefined);
            expect(tree.getCachedQuery(client, ['a', 'b'])?.state.data).to.equal('<a/b>');
        });
    });

    suite('refetchQuery', () => {
        context.test('Refetches', async ({ client }) => {
            let count = 0;
            const fetchableResource = resource<void, number>({
                key: ['key'],
                queryFn: () => {
                    count++;
                    return count;
                },
            });

            let fetched = await fetchableResource.query(client);
            expect(fetched).to.equal(1);

            fetched = await fetchableResource.query(client);
            expect(fetched).to.equal(1);

            await fetchableResource.refetchQuery(client);

            fetched = await fetchableResource.query(client);
            expect(fetched).to.equal(2);
        });

        context.test('Will not perform original fetch', async ({ client }) => {
            const fetchableResource = resource({
                key: (val: string) => ['key', val],
                queryFn: () => {
                    throw new Error('Will not run');
                },
            });

            await fetchableResource.refetchQuery(client, 'abc');

            expect(fetchableResource.hasState(client, 'abc')).to.equal(false);
        });
    });

    suite('cancelQuery', () => {
        context.test('Aborts in flight', async ({ client }) => {
            const abortableResource = resource({
                key: ['key'],
                queryFn: ({ signal }) => {
                    let isAborted = false;
                    signal.addEventListener(
                        'abort',
                        () => {
                            isAborted = true;
                        },
                        { once: true }
                    );
                    return isAborted;
                },
            });

            const fetching = abortableResource.query(client, {});

            await abortableResource.cancelQuery(client, []);

            await expect(fetching).to.be.rejectedWith(CancelledError);

            const queryState = abortableResource.getQueryState(client, true);
            assert.exists(queryState);
            expect(queryState.data).to.equal(undefined);

            const isRefetched = await abortableResource.query(client, {});
            expect(isRefetched).to.equal(false);
        });
    });

    suite('removeQuery', () => {
        const removableResource = resource({
            key: (num: number) => [num],
            queryFn: ({ params }) => params * 2,
        });

        context.test('Removes', async ({ client }) => {
            removableResource.populate(client, 1, 2);
            expect(removableResource.hasData(client, 1)).to.equal(true);

            removableResource.removeQuery(client, 1);

            expect(removableResource.hasState(client, 1)).to.equal(false);
        });

        context.test('Noop if not exists', async ({ client }) => {
            removableResource.removeQuery(client, 1);

            expect(removableResource.hasState(client, 1)).to.equal(false);
        });
    });

    suite('resetQuery', () => {
        const resettableContext = context.beforeEach(() => {
            let count = 0;

            const resettableResource = resource({
                key: (input: [number, string]) => input,
                queryFn: ({ params }) => {
                    const [num, str] = params;
                    count++;
                    return `${str}:${num + count}`;
                },
            });
            return { resettableResource };
        });

        resettableContext.test('Resets', async ({ client, resettableResource }) => {
            const prefetching = resettableResource.prefetchQuery(client, [1, 'a']);

            await resettableResource.resetQuery(client, [1, 'a']);

            await prefetching;

            expect(resettableResource.hasState(client, [1, 'a'])).to.equal(true);
            expect(resettableResource.hasData(client, [1, 'a'])).to.equal(false);

            const updated = await resettableResource.query(client, [1, 'a']);
            expect(updated).to.equal('a:3');
        });

        resettableContext.test('Noop if not exists', async ({ client, resettableResource }) => {
            await resettableResource.resetQuery(client, [2, 'b']);

            expect(resettableResource.hasState(client, [2, 'b'])).to.equal(false);
        });
    });
});
