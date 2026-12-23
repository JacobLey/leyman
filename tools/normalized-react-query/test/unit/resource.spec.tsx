import type { SkipToken } from '@tanstack/react-query';
import type { Linked, LinkOf } from 'normalized-react-query';
import {
    QueryClient,
    skipToken,
    useQueries,
    useQueryClient,
    useSuspenseQueries,
} from '@tanstack/react-query';
import { assert, expect } from '@leyman/expect';
import { beforeEach, suite } from 'mocha-chain';
import {
    resource,
    useNormalizedNullablePrefetchedSuspenseQuery,
    useNormalizedNullableSuspenseQuery,
    useNormalizedPrefetchedQuery,
    useNormalizedPrefetchedSuspenseQuery,
    useNormalizedPrefetchQuery,
    useNormalizedQuery,
    useNormalizedSuspenseQuery,
} from 'normalized-react-query';
import { austenId, fellowshipOfTheRingId, prideAndPrejudiceId, tolkienId } from '#test/data/api.js';
import { authors, books } from '#test/data/normalized.js';
import { createWrapper, renderHook, suspenseWrapper, waitFor } from '#test/data/render.js';
import { delayImmediate } from '#test/data/utils.js';

const authorsWithFavoriteAuthor = authors.propagate(author => ({
    ...author,
    favoriteAuthor: author.favoriteAuthor && authors.link(author.favoriteAuthor),
}));

suite('resource', () => {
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

    suite('link', () => {
        context.test(
            'A failing link that is not awaited does not reject unhandled',
            async ({ client }) => {
                const failing = resource<void, never>({
                    key: ['failing'],
                    queryFn: async () => {
                        throw new Error('<failed>');
                    },
                });
                const withFailingLink = authors.propagate(author => ({
                    ...author,
                    failing: failing.link(undefined, { retry: false }),
                }));
                const unhandled: unknown[] = [];
                const onUnhandled = (reason: unknown): void => {
                    unhandled.push(reason);
                };
                process.on('unhandledRejection', onUnhandled);
                try {
                    const author = await withFailingLink.query(client, { authorId: tolkienId });
                    expect(author.id).to.equal(tolkienId);
                    await waitFor(() => {
                        expect(failing.getQueryState(client)?.status).to.equal('error');
                    });
                    // Unhandled rejections are reported after the microtask queue drains
                    await new Promise(resolve => {
                        setImmediate(resolve);
                    });
                } finally {
                    process.off('unhandledRejection', onUnhandled);
                }
                expect(unhandled).to.deep.equal([]);
            }
        );

        context.test('From propagation', async ({ client }) => {
            const recursiveAuthor = authors.propagate(author =>
                authorsWithFavoriteAuthor.link({ authorId: author.id })
            );

            const tolkien = await recursiveAuthor.query(client, {
                authorId: tolkienId,
            });

            expect(tolkien.getQueryClient()).to.equal(client);
            expect(tolkien.getQueryable()).to.equal(authorsWithFavoriteAuthor);
            expect(tolkien.getParams()).to.deep.equal({ authorId: tolkienId });

            await tolkien
                .getQueryable()
                .getCachedQuery(tolkien.getQueryClient(), tolkien.getParams())!.promise;

            const tolkiensFavorite = tolkien
                .getQueryable()
                .getQueryData(tolkien.getQueryClient(), tolkien.getParams());
            expect(tolkiensFavorite?.favoriteAuthor).to.deep.equal({
                authorId: austenId,
            });
        });

        suite('Same instance', () => {
            interface Row {
                id: string;
                name: string;
            }
            const row = resource({
                key: ({ id }: { id: string; source?: string }) => ['row', id],
                queryFn: ({ params: { id } }) => id,
            });

            context.test('Only the rows that changed are new', async ({ client }) => {
                const rows = resource<void, Row[]>({
                    key: ['rows'],
                    queryFn: () => [],
                }).propagate(list =>
                    list.map(({ id, name }) => ({ name, link: row.link({ id }) }))
                );
                rows.setQueryData(client, undefined, [
                    { id: 'a', name: 'A' },
                    { id: 'b', name: 'B' },
                ]);
                const { result } = renderHook(() => useNormalizedQuery(rows, undefined), {
                    wrapper: createWrapper(client),
                });
                const [firstBefore, secondBefore] = result.current.data!;

                rows.setQueryData(client, undefined, [
                    { id: 'a', name: 'A' },
                    { id: 'b', name: 'changed' },
                ]);
                await waitFor(() => {
                    expect(result.current.data![1]!.name).to.equal('changed');
                });

                expect(result.current.data![0]).to.equal(firstBefore);
                expect(result.current.data![1]).to.not.equal(secondBefore);
                expect(result.current.data![1]!.link).to.equal(secondBefore!.link);
            });

            context.test('Not for params that differ outside of the key', async ({ client }) => {
                const first = await row.prefetchQuery(client, { id: 'a', source: 'first' });
                const second = await row.prefetchQuery(client, { id: 'a', source: 'second' });

                expect(first.getParams()).to.deep.equal({ id: 'a', source: 'first' });
                expect(second.getParams()).to.deep.equal({ id: 'a', source: 'second' });
            });

            context.test('Not for another client on the same cache', async ({ client }) => {
                const other = new QueryClient({ queryCache: client.getQueryCache() });
                await row.prefetchQuery(client, { id: 'a' });

                const link = await row.prefetchQuery(other, { id: 'a' });

                expect(link.getQueryClient()).to.equal(other);
            });

            context.test('Not once the query is removed', async ({ client }) => {
                const pending = row.prefetchQuery(client, { id: 'a' });
                row.removeQuery(client, { id: 'a' });

                const link = await pending;

                expect(link.getParams()).to.deep.equal({ id: 'a' });
            });
        });

        suite('Failed link', () => {
            /**
             * A parent that links to a query that always fails.
             *
             * @returns both, and how often the failing one was requested
             */
            const createFailing = () => {
                const counter = { requests: 0 };
                const failing = resource<void, never>({
                    key: ['failing'],
                    queryFn: () => {
                        counter.requests++;
                        throw new Error('<failed>');
                    },
                });
                const parent = resource({ key: ['parent'], queryFn: () => 'parent' }).propagate(
                    name => ({ name, failing: failing.link(undefined) })
                );
                return { counter, failing, parent };
            };

            context.test('Is requested at most twice by renders', async ({ client }) => {
                const { counter, failing, parent } = createFailing();
                parent.setQueryData(client, undefined, 'parent');
                const { rerender } = renderHook(
                    // A new `select` every time, which TanStack runs again on every render
                    () => useNormalizedQuery(parent, undefined, { select: ({ name }) => name }),
                    { wrapper: createWrapper(client) }
                );
                await waitFor(() => {
                    expect(failing.getQueryState(client, undefined)?.status).to.equal('error');
                });

                for (let i = 0; i < 5; i++) {
                    rerender();
                    await delayImmediate();
                }

                expect(counter.requests).to.equal(2);
            });

            context.test('Recovers for a component that suspends', async ({ client }) => {
                let hasFailed = false;
                const flaky = resource({
                    key: ['flaky'],
                    queryFn: async () => {
                        if (!hasFailed) {
                            hasFailed = true;
                            throw new Error('<failed once>');
                        }
                        return 'recovered';
                    },
                });
                const parent = resource({ key: ['parent'], queryFn: () => 'parent' }).propagate(
                    () => flaky.link(undefined)
                );
                await parent.query(client, undefined);
                await waitFor(() => {
                    expect(flaky.getQueryState(client, undefined)?.status).to.equal('error');
                });

                const { result } = renderHook(
                    () => {
                        const { data: link } = useNormalizedSuspenseQuery(parent, undefined);
                        return useNormalizedPrefetchedSuspenseQuery(link, { retry: false }).data;
                    },
                    { wrapper: createWrapper(client) }
                );

                await waitFor(() => {
                    expect(result.current).to.equal('recovered');
                });
            });

            context.test('Is requested by a component that reads it', async ({ client }) => {
                const { counter, failing, parent } = createFailing();
                const { failing: link } = await parent.query(client, undefined);
                await waitFor(() => {
                    expect(failing.getQueryState(client, undefined)?.status).to.equal('error');
                });

                renderHook(() => useNormalizedPrefetchedQuery(link, { retry: false }), {
                    wrapper: createWrapper(client),
                });

                expect(counter.requests).to.equal(2);
            });

            context.test('Is requested by the next query of the parent', async ({ client }) => {
                const { counter, failing, parent } = createFailing();
                await parent.query(client, undefined);
                await waitFor(() => {
                    expect(failing.getQueryState(client, undefined)?.status).to.equal('error');
                });

                await parent.query(client, undefined);
                await delayImmediate();

                expect(counter.requests).to.equal(2);
            });
        });

        context.test('Typed as Linked', () => {
            const toLinked = (
                link: ReturnType<typeof authors.link>
            ): Linked<unknown, readonly unknown[], unknown, any> & LinkOf<typeof authors> => link;
            expect(toLinked).to.be.a('function');
        });

        context.test('Does not take initialData', () => {
            const seeded = authors.propagate(author => ({
                ...author,
                // @ts-expect-error -- seed linked queries with `populate` in the parent's `queryFn`
                self: authors.link({ authorId: author.id }, { initialData: author }),
            }));
            const options = {
                staleTime: 0,
                initialData: { id: '', name: '', favoriteAuthor: null },
            };
            const seededFromVariable = authors.propagate(author => ({
                ...author,
                // @ts-expect-error -- not even through options held in a variable
                self: authors.link({ authorId: author.id }, options),
            }));
            expect(seeded).to.be.an.instanceOf(Object);
            expect(seededFromVariable).to.be.an.instanceOf(Object);
        });

        suite('Populated by the parent', () => {
            const populatedContext = beforeEach(() => {
                // Default `staleTime` of 0, with the populated queries' own `staleTime` set once for every path
                const client = new QueryClient();
                client.setQueryDefaults(['user'], { staleTime: Infinity });
                const fetched: string[] = [];
                const user = resource({
                    key: ({ id }: { id: string }) => ['user', id],
                    queryFn: async ({ params }) => {
                        fetched.push(params.id);
                        return { id: params.id, name: '<fetched>' };
                    },
                });
                const listed = { version: 0 };
                const userList = resource({
                    key: ['userList'],
                    queryFn: async ({ client: queryClient }) => {
                        listed.version++;
                        return ['<a>', '<b>'].map(id =>
                            user.populate(queryClient, { id }, { id, name: `<v${listed.version}>` })
                        );
                    },
                }).propagate(list => list.map(params => user.link(params)));
                return { client, fetched, user, userList };
            });

            populatedContext.test(
                'query links them without fetching, and each parent fetch updates them',
                async ({ client, fetched, user, userList }) => {
                    const links = await userList.query(client, undefined);
                    expect(links.map(link => link.getParams())).to.deep.equal([
                        { id: '<a>' },
                        { id: '<b>' },
                    ]);
                    expect(user.getQueryData(client, { id: '<b>' })).to.deep.equal({
                        id: '<b>',
                        name: '<v1>',
                    });

                    // The list is stale, so it is fetched again
                    await userList.query(client, undefined, { awaitLinks: true });
                    expect(user.getQueryData(client, { id: '<b>' })).to.deep.equal({
                        id: '<b>',
                        name: '<v2>',
                    });
                    await delayImmediate();
                    expect(fetched).to.deep.equal([]);
                }
            );

            populatedContext.test(
                'prefetchQuery links them without fetching',
                async ({ client, fetched, user, userList }) => {
                    await userList.prefetchQuery(client, undefined);
                    expect(user.getQueryData(client, { id: '<a>' })?.name).to.equal('<v1>');
                    await delayImmediate();
                    expect(fetched).to.deep.equal([]);
                }
            );

            populatedContext.test(
                'Hooks read them without fetching',
                async ({ client, fetched, userList }) => {
                    const { result } = renderHook(
                        () => {
                            const list = useNormalizedQuery(userList, undefined);
                            const first = useNormalizedPrefetchedQuery(list.data?.[0] ?? skipToken);
                            return first.data;
                        },
                        { wrapper: createWrapper(client) }
                    );

                    await waitFor(() => {
                        expect(result.current).to.deep.equal({ id: '<a>', name: '<v1>' });
                    });
                    await delayImmediate();
                    expect(fetched).to.deep.equal([]);
                }
            );
        });

        context.test('Cannot be invoked directly', async () => {
            expect(() => authors.link({ authorId: tolkienId })).to.throw(
                'Cannot call `link()` outside of `propagate`'
            );
        });

        context.test('Cannot be invoked after a propagation', async ({ client }) => {
            await authorsWithFavoriteAuthor.query(client, { authorId: tolkienId });

            expect(() => authors.link({ authorId: austenId })).to.throw(
                'Cannot call `link()` outside of `propagate`'
            );
        });
    });

    suite('get/setQueryData', () => {
        context.test('Set direct data', async ({ client }) => {
            const randomId = '<random-id>';
            const params = { authorId: randomId };
            const name = 'Joe Schmoe';

            expect(authors.getQueryState(client, params)).to.equal(undefined);

            authors.setQueryData(client, params, {
                name,
                id: randomId,
                favoriteAuthor: null,
            });

            const data = authors.getQueryData(client, params);
            assert.exists(data);
            expect(data.name).to.equal(name);

            const fetchedData = await authors.query(client, params);
            expect(fetchedData.name).to.equal(name);

            expect(authors.getQueryData(new QueryClient(), params)).to.equal(undefined);
        });

        context.test('Set populated data', async ({ client }) => {
            const authorId = '<author-id>';
            const authorParams = { authorId };
            const bookId = '<book-id>';
            const bookParams = { bookId };

            expect(authors.getQueryState(client, authorParams)).to.equal(undefined);
            expect(books.getQueryState(client, bookParams)).to.equal(undefined);

            expect(
                books.populate(client, bookParams, {
                    id: bookId,
                    title: '<title>',
                    author: authors.populate(client, authorParams, {
                        id: authorId,
                        name: '<name>',
                        favoriteAuthor: null,
                    }),
                })
            ).to.equal(bookParams);

            const book = books.getQueryData(client, bookParams);
            assert.exists(book);
            expect(book.author).to.equal(authorParams);

            const author = authors.getQueryData(client, authorParams);
            assert.exists(author);
            expect(author.name).to.equal('<name>');
        });
    });

    suite('Key hashing', () => {
        context.test('Does not take a hash for one call', () => {
            const client = new QueryClient();
            const options = { staleTime: 0, queryKeyHashFn: () => '<hash>' };
            const useCalls = (): void => {
                // @ts-expect-error -- would store the data where no other lookup finds it
                void authors.query(client, { authorId: tolkienId }, { queryHash: '<hash>' });
                // @ts-expect-error -- not even through options held in a variable
                void authors.query(client, { authorId: tolkienId }, options);
                // @ts-expect-error -- nor for a hook
                useNormalizedQuery(authors, { authorId: tolkienId }, { queryHash: '<hash>' });
                // @ts-expect-error -- nor skip the client's defaults, which hold its `queryKeyHashFn`
                void authors.query(client, { authorId: tolkienId }, { _defaulted: true });
                authors.propagate(author => ({
                    ...author,
                    // @ts-expect-error -- nor for a link
                    self: authors.link({ authorId: author.id }, { queryKeyHashFn: () => '<hash>' }),
                }));
            };
            expect(useCalls).to.be.a('function');
        });

        context.test("Follows the client's queryKeyHashFn", async () => {
            const client = new QueryClient();
            client.setQueryDefaults(['authors'], {
                queryKeyHashFn: key => `<${key.join('/')}>`,
                staleTime: Infinity,
            });

            const author = await authors.query(client, { authorId: tolkienId });

            expect(authors.getCachedQuery(client, { authorId: tolkienId })?.queryHash).to.equal(
                `<authors/${tolkienId}>`
            );
            expect(authors.getQueryData(client, { authorId: tolkienId })).to.equal(author);
            expect(await authors.query(client, { authorId: tolkienId })).to.equal(author);
        });

        context.test('Ignores hashing passed to one call anyway', async () => {
            const client = new QueryClient();
            client.setQueryDefaults(['authors'], {
                queryKeyHashFn: key => `<${key.join('/')}>`,
                staleTime: Infinity,
            });
            // What a caller without `exactOptionalPropertyTypes`, or without types, can still pass
            const passed = [
                { queryKeyHashFn: undefined },
                { queryHash: '<hash>' },
                { _defaulted: true },
            ] as unknown[] as never[];

            for (const options of passed) {
                await authors.query(client, { authorId: tolkienId }, options);
            }
            const { result } = renderHook(
                () => useNormalizedQuery(authors, { authorId: tolkienId }, passed[0]),
                { wrapper: createWrapper(client) }
            );

            await waitFor(() => {
                expect(result.current.data?.id).to.equal(tolkienId);
            });
            expect(
                client
                    .getQueryCache()
                    .getAll()
                    .map(query => query.queryHash)
            ).to.deep.equal([`<authors/${tolkienId}>`]);
        });
    });

    suite('query', () => {
        context.test('Get direct data', async ({ client }) => {
            const author = await authors.query(client, { authorId: tolkienId });

            expect(author.name).to.equal('J.R.R. Tolkien');
            expect(authors.getQueryData(client, { authorId: tolkienId })).to.equal(author);
        });

        context.test('Selects from propagated data', async ({ client }) => {
            const name = await authorsWithFavoriteAuthor.query(
                client,
                { authorId: tolkienId },
                { select: author => author.favoriteAuthor?.getParams().authorId }
            );

            expect(name).to.equal(austenId);
            expect(authors.getQueryData(client, { authorId: tolkienId })?.name).to.equal(
                'J.R.R. Tolkien'
            );
        });

        context.test('Loads links in the background', async ({ client }) => {
            await authorsWithFavoriteAuthor.query(client, { authorId: tolkienId });

            expect(authors.isFetching(client, { authorId: austenId })).to.equal(true);
        });

        context.test('Waits for links', async ({ client }) => {
            await authorsWithFavoriteAuthor.query(
                client,
                { authorId: tolkienId },
                { awaitLinks: true }
            );

            expect(authors.isFetching(client, { authorId: austenId })).to.equal(false);
            expect(authors.getQueryData(client, { authorId: austenId })?.name).to.equal(
                'Jane Austen'
            );
        });

        context.test('Throws when awaited link throws', async ({ client }) => {
            const authorWithFakeFavoriteBook = authors.propagate(author => ({
                ...author,
                favoriteBook: books.link({ bookId: '<fake-book-id>' }),
            }));

            await expect(authorWithFakeFavoriteBook.query(client, { authorId: tolkienId })).to.be
                .fulfilled;
            await expect(
                authorWithFakeFavoriteBook.query(
                    client,
                    { authorId: tolkienId },
                    { awaitLinks: true }
                )
            ).to.be.rejected;
        });

        context.test('Returns cached data when static', async ({ client }) => {
            const bookId = '<book-id>';
            books.setQueryData(
                client,
                { bookId },
                { id: bookId, title: '<title>', author: { authorId: tolkienId } }
            );

            const book = await books.query(client, { bookId }, { staleTime: 'static' });
            expect(book.title).to.equal('<title>');
        });
    });

    /* eslint-disable @typescript-eslint/no-deprecated -- Tests the deprecated methods until they are removed */
    suite('fetchQuery', () => {
        context.test('Get direct data', async ({ client }) => {
            const author = await authors.fetchQuery(client, { authorId: tolkienId });

            expect(author.name).to.equal('J.R.R. Tolkien');
            expect(authors.getQueryData(client, { authorId: tolkienId })).to.equal(author);
        });

        context.test('Get populated data', async ({ client }) => {
            const bookParams = { bookId: fellowshipOfTheRingId };

            const fetchBook = books.fetchQuery(client, bookParams);
            expect(books.isFetching(client, bookParams)).to.equal(true);
            expect(books.hasState(client, bookParams)).to.equal(true);
            expect(books.hasData(client, bookParams)).to.equal(false);
            expect(books.getQueryState(client, bookParams)).to.not.equal(undefined);
            const book = await fetchBook;

            expect(book.title).to.equal('Fellowship of the Ring');

            const fetchAuthor = authors.fetchQuery(client, book.author);
            expect(books.isFetching(client, { bookId: fellowshipOfTheRingId })).to.equal(false);
            expect(books.hasData(client, bookParams)).to.equal(true);
            expect(books.getQueryState(client, bookParams)).to.not.equal(undefined);
            const author = await fetchAuthor;

            expect(author.name).to.equal('J.R.R. Tolkien');
        });

        context.test('Throws when query throws', async ({ client }) => {
            await expect(books.fetchQuery(client, { bookId: '<not-a-real-id>' })).to.be.rejected;
        });

        context.test('Does not throw when propagated throws', async ({ client }) => {
            const authorWithFakeFavoriteBook = authors.propagate(author => ({
                ...author,
                favoriteBook: books.link({ bookId: '<fake-book-id>' }),
            }));

            await expect(authorWithFakeFavoriteBook.fetchQuery(client, { authorId: tolkienId })).to
                .be.fulfilled;
        });

        context.test('Triggers downstream propagation', async ({ client }) => {
            await authorsWithFavoriteAuthor.fetchQuery(client, {
                authorId: tolkienId,
            });

            expect(authors.isFetching(client, { authorId: austenId })).to.equal(true);
        });
    });
    /* eslint-enable @typescript-eslint/no-deprecated */

    suite('prefetchQuery', () => {
        context.test('Get direct data', async ({ client }) => {
            const linkedAuthor = await authors.prefetchQuery(client, { authorId: tolkienId });

            const author = authors.getQueryData(client, linkedAuthor.getParams());
            assert.exists(author);
            expect(author.name).to.equal('J.R.R. Tolkien');
        });

        context.test('Get populated data', async ({ client }) => {
            const linkedBook = await books.prefetchQuery(client, { bookId: fellowshipOfTheRingId });

            const book = books.getQueryData(client, linkedBook.getParams());
            assert.exists(book);
            expect(book.title).to.equal('Fellowship of the Ring');

            const author = authors.getQueryData(client, book.author);
            assert.exists(author);
            expect(author.name).to.equal('J.R.R. Tolkien');
        });

        context.test('Does not propagate failure', async ({ client }) => {
            await books.prefetchQuery(client, { bookId: '<not-a-real-id>' });
        });

        context.test('Triggers downstream propagation', async ({ client }) => {
            await authorsWithFavoriteAuthor.prefetchQuery(client, {
                authorId: tolkienId,
            });

            expect(authors.isFetching(client, { authorId: austenId })).to.equal(true);
        });
    });

    /* eslint-disable @typescript-eslint/no-deprecated -- Tests the deprecated methods until they are removed */
    suite('ensureQueryData', () => {
        context.test('Does not reload existing data', async ({ client }) => {
            const bookId = '<book-id>';
            books.setQueryData(
                client,
                { bookId },
                {
                    id: bookId,
                    title: '<title>',
                    author: { authorId: '<random-id>' },
                }
            );

            const book = await books.ensureQueryData(client, { bookId });
            expect(book.title).to.equal('<title>');

            await expect(authors.ensureQueryData(client, book.author)).to.be.rejected;
        });

        context.test('Get populated data', async ({ client }) => {
            await books.ensureQueryData(client, {
                bookId: fellowshipOfTheRingId,
            });

            const book = books.getQueryData(client, {
                bookId: fellowshipOfTheRingId,
            });
            assert.exists(book);
            expect(book.title).to.equal('Fellowship of the Ring');

            const author = authors.getQueryData(client, book.author);
            assert.exists(author);
            expect(author.name).to.equal('J.R.R. Tolkien');
        });

        context.test('Get propagated data', async ({ client }) => {
            await authorsWithFavoriteAuthor.ensureQueryData(client, {
                authorId: tolkienId,
            });

            const author = authorsWithFavoriteAuthor.getQueryData(client, { authorId: austenId });
            assert.exists(author);
            expect(author.name).to.equal('Jane Austen');
        });

        context.test('Waits for propagated data every time', async ({ client }) => {
            await authorsWithFavoriteAuthor.ensureQueryData(client, { authorId: tolkienId });
            authorsWithFavoriteAuthor.removeQuery(client, { authorId: austenId });

            await authorsWithFavoriteAuthor.ensureQueryData(client, { authorId: tolkienId });
            expect(
                authorsWithFavoriteAuthor.getQueryData(client, { authorId: austenId })?.name
            ).to.equal('Jane Austen');
        });

        context.test('Throws when failure', async ({ client }) => {
            await expect(books.ensureQueryData(client, { bookId: '<book-id>' })).to.be.rejected;
        });

        context.test('Throws when propagated failure', async ({ client }) => {
            const authorWithFavoriteFakeBook = authors.propagate(author => ({
                ...author,
                favoriteBook: books.link({ bookId: '<book-id>' }),
            }));

            await expect(
                authorWithFavoriteFakeBook.ensureQueryData(client, { authorId: tolkienId })
            ).to.be.rejected;
        });

        context.test(
            'Does not throw when propagated failure isolates errors',
            async ({ client }) => {
                const authorWithFavoriteIsolatedFakeBook = authors.propagate(author => ({
                    ...author,
                    favoriteBook: books.link({ bookId: '<book-id>' }, { isolateErrors: true }),
                }));

                await expect(
                    authorWithFavoriteIsolatedFakeBook.ensureQueryData(client, {
                        authorId: tolkienId,
                    })
                ).to.be.fulfilled;
            }
        );
    });
    /* eslint-enable @typescript-eslint/no-deprecated */

    /* eslint-disable @typescript-eslint/no-deprecated -- Tests the deprecated methods until they are removed */
    suite('revalidateIfStale', () => {
        const withCounted = context.beforeEach(() => {
            const counter = { calls: 0 };
            const counted = resource<void, number>({
                key: ['counted'],
                queryFn: async () => {
                    counter.calls++;
                    return counter.calls;
                },
            });
            return { counted, counter };
        });

        withCounted.test(
            'Refetches stale cached data in the background',
            async ({ client, counted, counter }) => {
                counted.setQueryData(client, undefined, 0);

                const data = await counted.ensureQueryData(client, undefined, {
                    revalidateIfStale: true,
                    staleTime: 0,
                });
                expect(data).to.equal(0);

                await counted.getCachedQuery(client, undefined)!.promise;
                expect(counter.calls).to.equal(1);
                expect(counted.getQueryData(client, undefined)).to.equal(1);
            }
        );

        withCounted.test(
            'Does not refetch unless requested',
            async ({ client, counted, counter }) => {
                counted.setQueryData(client, undefined, 0);

                const data = await counted.ensureQueryData(client, undefined, { staleTime: 0 });
                expect(data).to.equal(0);
                expect(client.isFetching()).to.equal(0);
                expect(counter.calls).to.equal(0);
            }
        );

        withCounted.test('Does not refetch fresh data', async ({ client, counted, counter }) => {
            counted.setQueryData(client, undefined, 0);

            const data = await counted.ensureQueryData(client, undefined, {
                revalidateIfStale: true,
            });
            expect(data).to.equal(0);
            expect(client.isFetching()).to.equal(0);
            expect(counter.calls).to.equal(0);
        });

        withCounted.test('Keeps the cached data when the refetch fails', async ({ client }) => {
            const failure = new Error('<failed>');
            const failing = resource<void, number>({
                key: ['failing'],
                queryFn: async () => {
                    throw failure;
                },
            });
            failing.setQueryData(client, undefined, 0);

            const data = await failing.ensureQueryData(client, undefined, {
                revalidateIfStale: true,
                staleTime: 0,
            });
            expect(data).to.equal(0);

            // Nothing waits for the refetch, so its error is only in the query's state
            await waitFor(() => {
                expect(failing.getQueryState(client, undefined)).to.include({
                    status: 'error',
                    error: failure,
                    data: 0,
                });
            });
            await delayImmediate();
        });

        withCounted.test('Fetches uncached data once', async ({ client, counted, counter }) => {
            const data = await counted.ensureQueryData(client, undefined, {
                revalidateIfStale: true,
                staleTime: 0,
            });
            expect(data).to.equal(1);
            expect(client.isFetching()).to.equal(0);
            expect(counter.calls).to.equal(1);
        });
    });
    /* eslint-enable @typescript-eslint/no-deprecated */

    suite('Stale links', () => {
        const staleContext = beforeEach(() => {
            // Default `staleTime` of 0, so cached data is stale
            const client = new QueryClient();
            const counter = { calls: 0 };
            const counted = resource<void, number>({
                key: ['counted'],
                queryFn: async () => {
                    counter.calls++;
                    return counter.calls;
                },
            });
            const linking = resource<void, string>({
                key: ['linking'],
                queryFn: () => '<linking>',
            }).propagate(data => ({ data, counted: counted.link(undefined) }));
            counted.setQueryData(client, undefined, 0);
            return { client, counted, counter, linking };
        });

        staleContext.test(
            'query refetches them in the background',
            async ({ client, counted, counter, linking }) => {
                await linking.query(client);

                await counted.getCachedQuery(client, undefined)!.promise;
                expect(counter.calls).to.equal(1);
            }
        );

        staleContext.test(
            'query with awaitLinks reads them from cache',
            async ({ client, counted, counter, linking }) => {
                await linking.query(client, undefined, { awaitLinks: true });

                expect(counted.isFetching(client, undefined)).to.equal(false);
                expect(counter.calls).to.equal(0);
            }
        );

        staleContext.test(
            'Hooks read them from cache',
            async ({ client, counted, counter, linking }) => {
                const { result } = renderHook(() => useNormalizedQuery(linking, undefined), {
                    wrapper: createWrapper(client),
                });

                await waitFor(() => {
                    expect(result.current.data?.data).to.equal('<linking>');
                });
                expect(counted.isFetching(client, undefined)).to.equal(false);
                expect(counter.calls).to.equal(0);
            }
        );

        /* eslint-disable @typescript-eslint/no-deprecated -- Tests the deprecated methods until they are removed */
        staleContext.test(
            'ensureQueryData returns cached data as-is',
            async ({ client, counted, counter }) => {
                expect(await counted.ensureQueryData(client, undefined)).to.equal(0);
                expect(counter.calls).to.equal(0);
            }
        );
        /* eslint-enable @typescript-eslint/no-deprecated */
    });

    suite('hooks', () => {
        const contextWithWrapper = context.beforeEach(({ client }) => ({
            wrapper: createWrapper(client),
        }));

        contextWithWrapper.test('Each hook applies its select', async ({ client, wrapper }) => {
            const params = { authorId: tolkienId };
            await authors.query(client, params);
            const selectName = ({ name }: { name: string }): string => name;

            const { result } = renderHook(
                () => {
                    const prefetched = useNormalizedPrefetchQuery(authors, params);
                    return [
                        useNormalizedQuery(authors, params, { select: selectName }).data,
                        useNormalizedPrefetchedQuery(prefetched, { select: selectName }).data,
                        useNormalizedSuspenseQuery(authors, params, { select: selectName }).data,
                        useNormalizedNullableSuspenseQuery(authors, params, { select: selectName })
                            ?.data,
                        useNormalizedPrefetchedSuspenseQuery(prefetched, { select: selectName })
                            .data,
                        useNormalizedNullablePrefetchedSuspenseQuery(prefetched, {
                            select: selectName,
                        })?.data,
                    ];
                },
                { wrapper }
            );

            expect(result.current).to.deep.equal(Array.from({ length: 6 }, () => 'J.R.R. Tolkien'));
        });

        contextWithWrapper.test(
            'Propagates once per data, not on every render',
            async ({ wrapper }) => {
                let propagations = 0;
                const counting = authors.propagate(author => {
                    propagations++;
                    return author;
                });
                const selectName = ({ name }: { name: string }): string => name;
                const selectId = ({ id }: { id: string }): string => id;

                const { result, rerender } = renderHook(
                    () => [
                        useNormalizedQuery(
                            counting,
                            { authorId: tolkienId },
                            { select: selectName }
                        ).data,
                        useNormalizedQuery(counting, { authorId: tolkienId }, { select: selectId })
                            .data,
                    ],
                    { wrapper }
                );
                await waitFor(() => {
                    expect(result.current).to.deep.equal(['J.R.R. Tolkien', tolkienId]);
                });
                const loaded = propagations;

                rerender();
                rerender();

                expect(propagations).to.equal(loaded);
            }
        );

        const bookWithAuthorsFavorite = books.propagate(book => ({
            ...book,
            author: authorsWithFavoriteAuthor.link(book.author),
        }));

        suite('useNormalizedQuery', () => {
            const useHook = ({ bookId }: { bookId: string }) => {
                const book = useNormalizedQuery(bookWithAuthorsFavorite, {
                    bookId,
                });

                const author = useNormalizedQuery(
                    authorsWithFavoriteAuthor,
                    book.data?.author.getParams() ?? skipToken,
                    {
                        initialData: {
                            id: '<fake-id>',
                            name: '<fake-name>',
                            favoriteAuthor: null,
                        },
                    }
                );

                const favoriteAuthor = useNormalizedQuery(
                    authors,
                    author.data?.favoriteAuthor?.getParams() ?? skipToken,
                    {
                        initialData: {
                            id: '<fake-id-2>',
                            name: '<fake-name-2>',
                            favoriteAuthor: null,
                        },
                    }
                );

                return {
                    book,
                    author,
                    favoriteAuthor,
                };
            };

            contextWithWrapper.test('Renders data once loaded', async ({ wrapper }) => {
                const { result } = renderHook(() => useHook({ bookId: fellowshipOfTheRingId }), {
                    wrapper,
                });

                expect(result.current.book.data).to.equal(undefined);
                expect(result.current.author.data?.id).to.equal(undefined);
                expect(result.current.favoriteAuthor.data).to.equal(undefined);

                // Favorite author is already linked by the time it renders, so initial data is not used
                await waitFor(() => {
                    expect(result.current.favoriteAuthor.data?.id).to.equal(austenId);
                });
                expect(result.current.book.data?.id).to.equal(fellowshipOfTheRingId);
                expect(result.current.author.data?.id).to.equal(tolkienId);
            });

            contextWithWrapper.test('Returns data when preloaded', async ({ client, wrapper }) => {
                await Promise.all([
                    bookWithAuthorsFavorite.query(
                        client,
                        {
                            bookId: fellowshipOfTheRingId,
                        },
                        { staleTime: 'static', awaitLinks: true }
                    ),
                    bookWithAuthorsFavorite.query(
                        client,
                        {
                            bookId: prideAndPrejudiceId,
                        },
                        { staleTime: 'static', awaitLinks: true }
                    ),
                ]);

                const { result, rerender } = renderHook(useHook, {
                    initialProps: { bookId: fellowshipOfTheRingId },
                    wrapper,
                });

                expect(result.current.book.data?.id).to.equal(fellowshipOfTheRingId);
                expect(result.current.author.data?.id).to.equal(tolkienId);
                expect(result.current.favoriteAuthor.data?.id).to.equal(austenId);

                rerender({ bookId: prideAndPrejudiceId });

                expect(result.current.book.data?.id).to.equal(prideAndPrejudiceId);
                expect(result.current.author.data?.id).to.equal(austenId);
                expect(result.current.favoriteAuthor.data).to.equal(undefined);
            });

            contextWithWrapper.test(
                'Respects initial data only when valid params',
                async ({ client, wrapper }) => {
                    await bookWithAuthorsFavorite.prefetchQuery(client, {
                        bookId: fellowshipOfTheRingId,
                    });

                    const { result, rerender } = renderHook(useHook, {
                        initialProps: { bookId: fellowshipOfTheRingId },
                        wrapper,
                    });

                    expect(result.current.book.data?.id).to.equal(fellowshipOfTheRingId);
                    expect(result.current.author.data?.id).to.equal(tolkienId);
                    expect(result.current.favoriteAuthor.data?.id).to.equal('<fake-id-2>');

                    await bookWithAuthorsFavorite.prefetchQuery(client, {
                        bookId: prideAndPrejudiceId,
                    });

                    rerender({ bookId: prideAndPrejudiceId });

                    expect(result.current.book.data?.id).to.equal(prideAndPrejudiceId);
                    expect(result.current.author.data?.id).to.equal(austenId);
                    expect(result.current.favoriteAuthor.data).to.equal(undefined);
                }
            );

            contextWithWrapper.test(
                'Re-renders when cache changes',
                async ({ client, wrapper }) => {
                    await bookWithAuthorsFavorite.query(
                        client,
                        { bookId: fellowshipOfTheRingId },
                        { awaitLinks: true }
                    );

                    const { result } = renderHook(
                        () => useHook({ bookId: fellowshipOfTheRingId }),
                        {
                            wrapper,
                        }
                    );

                    expect(result.current.author.data?.name).to.equal('J.R.R. Tolkien');

                    authors.setQueryData(
                        client,
                        { authorId: tolkienId },
                        {
                            id: tolkienId,
                            name: '<new-name>',
                            favoriteAuthor: null,
                        }
                    );

                    await waitFor(() => {
                        expect(result.current.author.data?.name).to.equal('<new-name>');
                    });
                    expect(result.current.favoriteAuthor.data).to.equal(undefined);
                }
            );

            contextWithWrapper.test(
                'A failing linked query does not reject unhandled',
                async ({ client, wrapper }) => {
                    const failing = resource<void, never>({
                        key: ['failing'],
                        queryFn: async () => {
                            throw new Error('<failed>');
                        },
                    });
                    const withFailingLink = authors.propagate(author => ({
                        ...author,
                        failing: failing.link(undefined, { retry: false }),
                    }));
                    const unhandled: unknown[] = [];
                    const onUnhandled = (reason: unknown): void => {
                        unhandled.push(reason);
                    };
                    process.on('unhandledRejection', onUnhandled);
                    try {
                        const { result } = renderHook(
                            () => useNormalizedQuery(withFailingLink, { authorId: tolkienId }),
                            { wrapper }
                        );
                        await waitFor(() => {
                            expect(result.current.data?.id).to.equal(tolkienId);
                        });
                        await waitFor(() => {
                            expect(failing.getQueryState(client)?.status).to.equal('error');
                        });
                        // Unhandled rejections are reported after the microtask queue drains
                        await new Promise(resolve => {
                            setImmediate(resolve);
                        });
                    } finally {
                        process.off('unhandledRejection', onUnhandled);
                    }
                    expect(unhandled).to.deep.equal([]);
                }
            );
        });

        suite('getUseQueryOptions', () => {
            const useHook = () => {
                const qc = useQueryClient();
                return useQueries({
                    queries: [
                        books.getUseQueryOptions(qc, {
                            bookId: fellowshipOfTheRingId,
                        }),
                        bookWithAuthorsFavorite.getUseQueryOptions(
                            qc,
                            {
                                bookId: prideAndPrejudiceId,
                            },
                            {
                                select: pride => pride.author.getParams().authorId,
                            }
                        ),
                        authors.getUseQueryOptions(qc, skipToken, {
                            select: () => {
                                throw new Error('Does not run');
                            },
                        }),
                        authorsWithFavoriteAuthor.getUseQueryOptions(qc, {
                            authorId: tolkienId,
                        }),
                    ],
                    combine: ([fellowship, pride, skipped, tolkien]) => ({
                        fellowshipId: fellowship.data?.id,
                        austenId: pride.data,
                        skipped: skipped.data,
                        tolkienId: tolkien.data?.id,
                    }),
                });
            };

            contextWithWrapper.test('useQueries', async ({ wrapper }) => {
                const { result } = renderHook(() => useHook(), {
                    wrapper,
                });

                expect(result.current).to.deep.equal({
                    fellowshipId: undefined,
                    austenId: undefined,
                    skipped: undefined,
                    tolkienId: undefined,
                });

                await waitFor(() => {
                    expect(result.current).to.deep.equal({
                        austenId,
                        tolkienId,
                        fellowshipId: fellowshipOfTheRingId,
                        skipped: undefined,
                    });
                });
            });
        });

        suite('useNormalizedPrefetchedQuery', () => {
            const useHook = ({ bookId }: { bookId: string }) => {
                const prefetched = useNormalizedPrefetchQuery(bookWithAuthorsFavorite, { bookId });

                const book = useNormalizedPrefetchedQuery(prefetched);

                const author = useNormalizedPrefetchedQuery(book.data?.author ?? skipToken, {
                    initialData: {
                        id: '<fake-id>',
                        name: '<fake-name>',
                        favoriteAuthor: null,
                    },
                });

                const favoriteAuthor = useNormalizedPrefetchedQuery(
                    author.data?.favoriteAuthor ?? skipToken,
                    {
                        initialData: {
                            id: '<fake-id-2>',
                            name: '<fake-name-2>',
                            favoriteAuthor: null,
                        },
                    }
                );

                return {
                    book,
                    author,
                    favoriteAuthor,
                };
            };

            contextWithWrapper.test('Renders data once loaded', async ({ client, wrapper }) => {
                const { result } = renderHook(() => useHook({ bookId: fellowshipOfTheRingId }), {
                    wrapper,
                });

                expect(result.current.book.data).to.equal(undefined);
                expect(result.current.author.data?.id).to.equal(undefined);
                expect(result.current.favoriteAuthor.data).to.equal(undefined);
                expect(
                    bookWithAuthorsFavorite.isFetching(client, { bookId: fellowshipOfTheRingId })
                ).to.equal(true);

                // Favorite author is already linked by the time it renders, so initial data is not used
                await waitFor(() => {
                    expect(result.current.favoriteAuthor.data?.id).to.equal(austenId);
                });
                expect(result.current.book.data?.id).to.equal(fellowshipOfTheRingId);
                expect(result.current.author.data?.id).to.equal(tolkienId);
            });

            context.test('Renders disabled without a provider', () => {
                const { result } = renderHook(() => useNormalizedPrefetchedQuery(skipToken));

                expect(result.current.data).to.equal(undefined);
                expect(result.current.fetchStatus).to.equal('idle');
            });

            context.test(
                'Throws for a link from another client than the hook started with',
                async ({ client }) => {
                    const recursiveAuthor = authors.propagate(author =>
                        authors.link({ authorId: author.id })
                    );
                    const linked = await recursiveAuthor.query(client, { authorId: tolkienId });

                    // Without a provider, it starts on a client of its own
                    const { rerender } = renderHook(
                        ({ link }: { link: SkipToken | typeof linked }) =>
                            useNormalizedPrefetchedQuery(link),
                        { initialProps: { link: skipToken } }
                    );
                    expect(() => {
                        rerender({ link: linked });
                    }).to.throw(
                        'A link was created with a different QueryClient than this hook first rendered with'
                    );
                }
            );

            contextWithWrapper.test(
                'Uses the context client while disabled, so a link from it works',
                async ({ client, wrapper }) => {
                    const recursiveAuthor = authors.propagate(author =>
                        authors.link({ authorId: author.id })
                    );
                    const linked = await recursiveAuthor.query(client, { authorId: tolkienId });

                    const { result, rerender } = renderHook(
                        ({ link }: { link: SkipToken | typeof linked }) =>
                            useNormalizedPrefetchedQuery(link),
                        { initialProps: { link: skipToken }, wrapper }
                    );
                    rerender({ link: linked });
                    await waitFor(() => {
                        expect(result.current.data?.id).to.equal(tolkienId);
                    });

                    // Only seen if the hook reads the linked client
                    authors.setQueryData(client, { authorId: tolkienId }, author => ({
                        ...author!,
                        name: '<renamed>',
                    }));
                    await waitFor(() => {
                        expect(result.current.data?.name).to.equal('<renamed>');
                    });
                }
            );

            context.test('Prefetches once in strict mode', async ({ client }) => {
                let calls = 0;
                const counted = resource<void, number>({
                    key: ['counted'],
                    queryFn: async () => {
                        calls++;
                        return calls;
                    },
                });

                const { result } = renderHook(
                    () =>
                        useNormalizedPrefetchedQuery(
                            useNormalizedPrefetchQuery(counted, undefined)
                        ),
                    { wrapper: createWrapper(client), reactStrictMode: true }
                );

                await waitFor(() => {
                    expect(result.current.data).to.equal(1);
                });
                expect(calls).to.equal(1);
            });
        });

        suite('useNormalizedPrefetchQuery', () => {
            contextWithWrapper.test('Returns the same link every render', ({ wrapper }) => {
                const { result, rerender } = renderHook(
                    () => useNormalizedPrefetchQuery(authors, { authorId: tolkienId }),
                    { wrapper }
                );
                const first = result.current;

                rerender();

                expect(result.current).to.equal(first);
            });

            contextWithWrapper.test('Fetches without a reader', ({ client, wrapper }) => {
                renderHook(() => useNormalizedPrefetchQuery(authors, { authorId: tolkienId }), {
                    wrapper,
                });

                expect(authors.isFetching(client, { authorId: tolkienId })).to.equal(true);
            });

            context.test('Does not refetch stale cached data', () => {
                // Default `staleTime` of 0, so cached data is stale
                const client = new QueryClient();
                authors.setQueryData(
                    client,
                    { authorId: tolkienId },
                    { id: tolkienId, name: '<cached>', favoriteAuthor: null }
                );

                renderHook(() => useNormalizedPrefetchQuery(authors, { authorId: tolkienId }), {
                    wrapper: createWrapper(client),
                });

                expect(authors.isFetching(client, { authorId: tolkienId })).to.equal(false);
            });
        });

        suite('useNormalizedSuspenseQuery', () => {
            const useHook = () => {
                const book = useNormalizedSuspenseQuery(bookWithAuthorsFavorite, {
                    bookId: fellowshipOfTheRingId,
                });

                const author = useNormalizedSuspenseQuery(
                    authorsWithFavoriteAuthor,
                    book.data.author.getParams()
                );

                const favoriteAuthor = useNormalizedSuspenseQuery(
                    authors,
                    author.data.favoriteAuthor!.getParams()
                );

                return {
                    book,
                    author,
                    favoriteAuthor,
                };
            };

            contextWithWrapper.test(
                'Suspends as new data is loaded',
                async ({ client, wrapper }) => {
                    const { result } = renderHook(() => useHook(), { wrapper });

                    expect(result.current).to.equal(null);
                    expect(
                        books.getQueryState(client, { bookId: fellowshipOfTheRingId })?.fetchStatus
                    ).to.equal('fetching');
                    expect(authors.getQueryState(client, { authorId: tolkienId })).to.equal(
                        undefined
                    );
                    expect(authors.getQueryState(client, { authorId: austenId })).to.equal(
                        undefined
                    );

                    await waitFor(() => {
                        expect(result.current).to.not.equal(null);
                    });
                    expect(result.current.book.data.id).to.equal(fellowshipOfTheRingId);
                    expect(result.current.author.data.id).to.equal(tolkienId);
                    expect(result.current.favoriteAuthor.data.id).to.equal(austenId);
                }
            );
        });

        suite('getUseSuspenseQueryOptions', () => {
            const useHook = () => {
                const qc = useQueryClient();
                return useSuspenseQueries({
                    queries: [
                        books.getUseSuspenseQueryOptions(qc, {
                            bookId: fellowshipOfTheRingId,
                        }),
                        bookWithAuthorsFavorite.getUseSuspenseQueryOptions(
                            qc,
                            {
                                bookId: prideAndPrejudiceId,
                            },
                            {
                                select: pride => pride.author.getParams().authorId,
                            }
                        ),
                        authorsWithFavoriteAuthor.getUseSuspenseQueryOptions(qc, {
                            authorId: tolkienId,
                        }),
                    ],
                    combine: ([fellowship, pride, tolkien]) => ({
                        fellowshipId: fellowship.data.id,
                        austenId: pride.data,
                        tolkienId: tolkien.data.id,
                    }),
                });
            };

            contextWithWrapper.test('useSuspenseQueries', async ({ wrapper }) => {
                const { result } = renderHook(() => useHook(), { wrapper });

                expect(result.current).to.equal(null);

                await waitFor(() => {
                    expect(result.current).to.deep.equal({
                        austenId,
                        tolkienId,
                        fellowshipId: fellowshipOfTheRingId,
                    });
                });
            });
        });

        suite('useNormalizedNullableSuspenseQuery', () => {
            const useHook = () => {
                const book = useNormalizedNullableSuspenseQuery(bookWithAuthorsFavorite, {
                    bookId: prideAndPrejudiceId,
                });

                const author = useNormalizedNullableSuspenseQuery(
                    authorsWithFavoriteAuthor,
                    book!.data.author.getParams()
                );

                const favoriteAuthor = useNormalizedNullableSuspenseQuery(
                    authors,
                    author!.data.favoriteAuthor?.getParams() ?? skipToken
                );

                return {
                    book,
                    author,
                    favoriteAuthor,
                };
            };

            contextWithWrapper.test('Suspends only when loading', async ({ wrapper }) => {
                const { result } = renderHook(() => useHook(), { wrapper });

                expect(result.current).to.equal(null);

                await waitFor(() => {
                    expect(result.current).to.not.equal(null);
                });
                expect(result.current.book).to.not.equal(null);
                expect(result.current.book!.data.id).to.equal(prideAndPrejudiceId);
                expect(result.current.author).to.not.equal(null);
                expect(result.current.author!.data.id).to.equal(austenId);
                expect(result.current.favoriteAuthor).to.equal(null);
            });

            contextWithWrapper.test(
                'Loads once params are provided',
                async ({ client, wrapper }) => {
                    const { result, rerender } = renderHook(
                        ({ params }: { params: SkipToken | { authorId: string } }) => ({
                            author: useNormalizedNullableSuspenseQuery(authors, params),
                        }),
                        { initialProps: { params: skipToken }, wrapper }
                    );

                    expect(result.current).to.deep.equal({ author: null });

                    // Placeholder for skipped query is safe to refetch
                    await client.refetchQueries();
                    expect(result.current).to.deep.equal({ author: null });
                    expect(
                        client
                            .getQueryCache()
                            .getAll()
                            .map(query => query.state.status)
                    ).to.deep.equal(['success']);

                    rerender({ params: { authorId: tolkienId } });

                    await waitFor(() => {
                        expect(result.current.author?.data.id).to.equal(tolkienId);
                    });
                }
            );
        });

        suite('useNormalizedPrefetchedSuspenseQuery', () => {
            const useHook = ({ bookId }: { bookId: string }) => {
                const prefetched = useNormalizedPrefetchQuery(bookWithAuthorsFavorite, { bookId });

                const book = useNormalizedPrefetchedSuspenseQuery(prefetched);

                const author = useNormalizedPrefetchedSuspenseQuery(book.data.author);

                const favoriteAuthor = useNormalizedPrefetchedSuspenseQuery(
                    author.data.favoriteAuthor!,
                    {
                        initialData: {
                            id: '<fake-id>',
                            name: '<fake-author>',
                            favoriteAuthor: null,
                        },
                    }
                );

                return {
                    book,
                    author,
                    favoriteAuthor,
                };
            };

            contextWithWrapper.test(
                'Suspends before data is loaded',
                async ({ client, wrapper }) => {
                    const { result } = renderHook(
                        () => useHook({ bookId: fellowshipOfTheRingId }),
                        { wrapper }
                    );

                    expect(result.current).to.equal(null);
                    expect(
                        books.getQueryState(client, { bookId: fellowshipOfTheRingId })?.fetchStatus
                    ).to.equal('fetching');
                    expect(authors.getQueryState(client, { authorId: tolkienId })).to.equal(
                        undefined
                    );

                    await waitFor(() => {
                        expect(result.current.favoriteAuthor.data.id).to.equal(austenId);
                    });
                    expect(result.current.book.data.id).to.equal(fellowshipOfTheRingId);
                    expect(result.current.author.data.id).to.equal(tolkienId);
                }
            );

            contextWithWrapper.test(
                'Renders initial data until link is loaded',
                async ({ client, wrapper }) => {
                    await books.prefetchQuery(client, { bookId: fellowshipOfTheRingId });
                    await authors.prefetchQuery(client, { authorId: tolkienId });

                    const { result } = renderHook(
                        () => useHook({ bookId: fellowshipOfTheRingId }),
                        { wrapper }
                    );

                    expect(result.current.favoriteAuthor.data.id).to.equal('<fake-id>');
                }
            );

            context.test('Reads the link client without a provider', async () => {
                const linkClient = new QueryClient();
                const linked = await books.prefetchQuery(linkClient, {
                    bookId: fellowshipOfTheRingId,
                });

                const { result } = renderHook(() => useNormalizedPrefetchedSuspenseQuery(linked), {
                    wrapper: suspenseWrapper,
                });

                expect(result.current.data.id).to.equal(fellowshipOfTheRingId);
            });

            contextWithWrapper.test(
                'Reads the link client over the provider client',
                async ({ client, wrapper }) => {
                    const linkClient = new QueryClient();
                    const linked = await books.prefetchQuery(linkClient, {
                        bookId: fellowshipOfTheRingId,
                    });

                    const { result } = renderHook(
                        () => useNormalizedPrefetchedSuspenseQuery(linked),
                        { wrapper }
                    );

                    expect(result.current.data.id).to.equal(fellowshipOfTheRingId);
                    expect(books.hasState(client, { bookId: fellowshipOfTheRingId })).to.equal(
                        false
                    );
                }
            );
        });

        suite('useNormalizedNullablePrefetchedSuspenseQuery', () => {
            const useHook = ({ bookId }: { bookId: string }) => {
                const prefetched = useNormalizedPrefetchQuery(bookWithAuthorsFavorite, { bookId });

                const book = useNormalizedNullablePrefetchedSuspenseQuery(prefetched);

                const author = useNormalizedNullablePrefetchedSuspenseQuery(book?.data.author);

                const favoriteAuthor = useNormalizedNullablePrefetchedSuspenseQuery(
                    author?.data.favoriteAuthor ?? skipToken,
                    {
                        initialData: {
                            id: '<fake-id>',
                            name: '<fake-author>',
                            favoriteAuthor: null,
                        },
                    }
                );

                return {
                    book,
                    author,
                    favoriteAuthor,
                };
            };

            contextWithWrapper.test('Suspends before data is loaded', async ({ wrapper }) => {
                const { result, rerender } = renderHook(useHook, {
                    initialProps: { bookId: fellowshipOfTheRingId },
                    wrapper,
                });

                expect(result.current).to.equal(null);

                await waitFor(() => {
                    expect(result.current.favoriteAuthor?.data.id).to.equal(austenId);
                });
                expect(result.current.book?.data.id).to.equal(fellowshipOfTheRingId);
                expect(result.current.author?.data.id).to.equal(tolkienId);

                rerender({ bookId: prideAndPrejudiceId });

                await waitFor(() => {
                    expect(result.current.book?.data.id).to.equal(prideAndPrejudiceId);
                });
                expect(result.current.author?.data.id).to.equal(austenId);
                expect(result.current.favoriteAuthor).to.equal(null);
            });
        });
    });
});
