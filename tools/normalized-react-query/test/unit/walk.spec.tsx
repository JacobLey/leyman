import type { QueryClient as Client } from '@tanstack/react-query';
import { QueryClient } from '@tanstack/react-query';
import { expect } from '@leyman/expect';
import { beforeEach, suite } from 'mocha-chain';
import { resource, useNormalizedQuery } from 'normalized-react-query';
import { createGraph } from '#test/data/graph.js';
import { createWrapper, renderHook, waitFor } from '#test/data/render.js';

type Graph = ReturnType<typeof createGraph>;

/**
 * Waits until every query has either loaded or failed.
 *
 * @param client - query client
 * @param ids - ids of the nodes that load
 */
const settled = async (client: Client, ids: readonly string[]): Promise<void> => {
    await waitFor(() => {
        const queries = client.getQueryCache().getAll();
        expect(queries).to.have.lengthOf(ids.length);
        expect(queries.filter(({ state }) => state.status === 'pending')).to.deep.equal([]);
    });
    // Whatever the last one to load links to
    await new Promise(resolve => {
        setImmediate(resolve);
    });
};

const starts: Record<string, (graph: Graph, client: Client) => Promise<void>> = {
    hook: async ({ nodes }, client) => {
        renderHook(() => useNormalizedQuery(nodes, { id: 'root' }), {
            wrapper: createWrapper(client),
        });
    },
    query: async ({ nodes }, client) => {
        await nodes.query(client, { id: 'root' });
    },
    awaitLinks: async ({ nodes }, client) => {
        await nodes.query(client, { id: 'root' }, { awaitLinks: true, staleTime: 'static' });
    },
};

const graphs: Record<string, Readonly<Record<string, readonly string[]>>> = {
    'A query that links to itself': { root: ['root'] },
    'Two queries that link to each other': { root: ['other'], other: ['root'] },
    'An infinite query in the cycle': { root: ['pages-a'], 'pages-a': ['root'] },
    'A cycle that does not include the first query': { root: ['a'], a: ['b'], b: ['a'] },
    'Queries that several others link to': {
        root: ['a1', 'a2', 'a3'],
        a1: ['b1', 'b2', 'b3'],
        a2: ['b1', 'b2', 'b3'],
        a3: ['b1', 'b2', 'b3'],
        b1: ['pages-c'],
        b2: ['pages-c'],
        b3: ['pages-c'],
        'pages-c': [],
    },
};

suite('walk', () => {
    const context = beforeEach(() => ({
        client: new QueryClient({ defaultOptions: { queries: { retry: false } } }),
    }));

    for (const [start, run] of Object.entries(starts)) {
        suite(`From ${start}`, () => {
            for (const [name, edges] of Object.entries(graphs)) {
                context.test(`Loads each query once: ${name}`, async ({ client }) => {
                    const graph = createGraph(edges);

                    await run(graph, client);
                    await settled(client, Object.keys(edges));

                    expect(graph.fetches).to.deep.equal(
                        Object.fromEntries(Object.keys(edges).map(id => [id, 1]))
                    );
                    // A hook's own query is propagated once more when something links back to it
                    expect(Math.max(...Object.values(graph.propagations))).to.be.at.most(2);
                });
            }
        });
    }

    context.test('Propagates each query once', async ({ client }) => {
        const edges = graphs['Queries that several others link to']!;
        const graph = createGraph(edges);

        await graph.nodes.query(client, { id: 'root' }, { awaitLinks: true });

        expect(graph.propagations).to.deep.equal(
            Object.fromEntries(Object.keys(edges).map(id => [id, 1]))
        );
    });

    context.test('A walk from cached data propagates again', async ({ client }) => {
        const graph = createGraph({ root: ['a'], a: ['root'] });
        const options = { awaitLinks: true, staleTime: 'static' } as const;

        await graph.nodes.query(client, { id: 'root' }, options);
        await graph.nodes.query(client, { id: 'root' }, options);

        expect(graph.propagations).to.deep.equal({ root: 2, a: 2 });
    });

    context.test('Waits for everything a cycle leads to', async ({ client }) => {
        const graph = createGraph({ root: ['a'], a: ['root', 'b'], b: ['a', 'c'], c: [] });

        await graph.nodes.query(client, { id: 'root' }, { awaitLinks: true });

        expect(graph.nodes.getQueryData(client, { id: 'c' })).to.deep.equal({ id: 'c', links: [] });
    });

    context.test('Rejects when a query inside a cycle fails', async ({ client }) => {
        const graph = createGraph({ root: ['a'], a: ['root', 'missing'] });

        await expect(
            graph.nodes.query(client, { id: 'root' }, { awaitLinks: true })
        ).to.be.rejectedWith('missing failed');
        expect(graph.fetches).to.deep.equal({ root: 1, a: 1, missing: 1 });
    });

    for (const start of ['hook', 'query']) {
        context.test(
            `A query that fails inside a cycle is tried once: ${start}`,
            async ({ client }) => {
                const graph = createGraph({ root: ['a'], a: ['root', 'missing'] });

                await starts[start]!(graph, client);
                await settled(client, ['root', 'a', 'missing']);

                expect(graph.fetches).to.deep.equal({ root: 1, a: 1, missing: 1 });
            }
        );
    }

    suite('isolateErrors', () => {
        context.test('Covers everything below the link', async ({ client }) => {
            const graph = createGraph(
                { root: ['a'], a: ['b'], b: ['a', 'missing', 'c'], c: ['d'], d: [] },
                { isolated: ['a'] }
            );

            await graph.nodes.query(client, { id: 'root' }, { awaitLinks: true });

            // The failure doesn't stop the wait for the others either
            expect(graph.propagations).to.deep.equal({ root: 1, a: 1, b: 1, c: 1, d: 1 });
        });

        context.test('A link without it still rejects', async ({ client }) => {
            const graph = createGraph(
                { root: ['a', 'b'], a: ['shared'], b: ['shared'], shared: ['missing'] },
                { isolated: ['a'] }
            );

            await expect(
                graph.nodes.query(client, { id: 'root' }, { awaitLinks: true })
            ).to.be.rejectedWith('missing failed');
        });

        context.test('Propagates once when first linked without it', async ({ client }) => {
            const graph = createGraph(
                { root: ['b', 'a'], a: ['shared'], b: ['shared'], shared: [] },
                { isolated: ['a'] }
            );

            await graph.nodes.query(client, { id: 'root' }, { awaitLinks: true });

            expect(graph.propagations).to.deep.equal({ root: 1, a: 1, b: 1, shared: 1 });
        });
    });

    context.test('A stale query is refetched once, however many link to it', async ({ client }) => {
        const graph = createGraph({
            root: ['a', 'b'],
            a: ['shared'],
            b: ['shared'],
            shared: ['root'],
        });
        await graph.nodes.query(client, { id: 'root' }, { awaitLinks: true });

        await graph.nodes.query(client, { id: 'root' });
        await waitFor(() => {
            expect(graph.fetches).to.deep.equal({ root: 2, a: 2, b: 2, shared: 2 });
        });
        await settled(client, ['root', 'a', 'b', 'shared']);

        expect(graph.fetches).to.deep.equal({ root: 2, a: 2, b: 2, shared: 2 });
    });

    context.test('Links after another query is propagated in the callback', async ({ client }) => {
        const leaf = resource({ key: ['leaf'], queryFn: () => 'leaf' });
        const inner = resource({ key: ['inner'], queryFn: () => 'inner' }).propagate(() => ({
            leaf: leaf.link(undefined),
        }));
        const outer = resource({ key: ['outer'], queryFn: () => 'outer' }).propagate(() => ({
            inner: inner.getUseSuspenseQueryOptions(client, undefined).select('inner'),
            leaf: leaf.link(undefined),
        }));

        const { inner: propagated } = await outer.query(client, undefined, { awaitLinks: true });

        expect(propagated.leaf.getQueryable()).to.equal(leaf);
    });
});
