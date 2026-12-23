import { QueryClient, useMutation } from '@tanstack/react-query';
import { expect } from '@leyman/expect';
import { beforeEach, suite } from 'mocha-chain';
import {
    resource,
    useNormalizedPrefetchedQuery,
    useNormalizedSuspenseQuery,
} from 'normalized-react-query';
import { createWrapper, renderHook, waitFor } from '#test/data/render.js';

interface User {
    readonly id: number;
    readonly name: string;
}

// The hook is the one in the linked queries guide
suite('An optimistic update', () => {
    const context = beforeEach(async () => {
        const server = {
            user: { id: 1, name: 'Old' },
            read: async (): Promise<User> => server.user,
            rename: async (change: User): Promise<User> => change,
        };

        const users = resource({
            key: ({ id }: { id: number }) => ['users', id],
            queryFn: async () => server.read(),
        });
        const userList = resource({
            key: ['userList'],
            queryFn: async ({ client }) => [users.populate(client, { id: 1 }, await server.read())],
        }).propagate(list => list.map(params => users.link(params)));
        const useRenameUser = () =>
            useMutation({
                mutationFn: async (change: User) => server.rename(change),
                onMutate: async ({ id, name }, { client }) => {
                    await users.cancelQuery(client, { id });
                    const previous = users.getQueryData(client, { id });
                    users.setQueryData(client, { id }, user => user && { ...user, name });
                    return previous;
                },
                onError: (_error, { id }, previous, { client }) => {
                    users.setQueryData(client, { id }, previous);
                },
                onSettled: async (_user, _error, { id }, _previous, { client }) =>
                    users.invalidateQuery(client, { id }),
            });

        const client = new QueryClient();
        client.setQueryDefaults(['users'], { staleTime: 60_000 });
        await userList.query(client, undefined);
        const { result, unmount } = renderHook(
            () => {
                const { data: list } = useNormalizedSuspenseQuery(userList, undefined);
                return {
                    inList: useNormalizedPrefetchedQuery(list[0]).data?.name,
                    onItsOwn: useNormalizedSuspenseQuery(users, { id: 1 }).data.name,
                    rename: useRenameUser(),
                };
            },
            { wrapper: createWrapper(client) }
        );
        const names = () => [result.current.inList, result.current.onItsOwn];
        return { client, names, result, server, unmount, users };
    });
    context.afterEach(({ client, unmount }) => {
        unmount();
        client.clear();
    });

    context.test(
        'Shows everywhere before the server answers',
        async ({ names, result, server }) => {
            const answer = Promise.withResolvers<User>();
            server.rename = async () => answer.promise;
            expect(names()).to.deep.equal(['Old', 'Old']);

            result.current.rename.mutate({ id: 1, name: 'New' });
            await waitFor(() => {
                expect(names()).to.deep.equal(['New', 'New']);
            });
            expect(result.current.rename.isPending).to.equal(true);

            // The server may store something else
            server.user = { id: 1, name: 'NEW' };
            answer.resolve(server.user);
            await waitFor(() => {
                expect(names()).to.deep.equal(['NEW', 'NEW']);
            });
        }
    );

    context.test('Is undone when the server refuses', async ({ names, result, server }) => {
        const answer = Promise.withResolvers<User>();
        server.rename = async () => answer.promise;
        const refetch = Promise.withResolvers<User>();
        server.read = async () => refetch.promise;

        result.current.rename.mutate({ id: 1, name: 'New' });
        await waitFor(() => {
            expect(names()).to.deep.equal(['New', 'New']);
        });
        answer.reject(new Error('Name is taken'));

        // Before the refetch answers
        await waitFor(() => {
            expect(names()).to.deep.equal(['Old', 'Old']);
        });
        refetch.resolve(server.user);
        await waitFor(() => {
            expect(result.current.rename.isError).to.equal(true);
        });
    });

    context.test(
        'Is not overwritten by a response that was on its way',
        async ({ client, names, result, server, users }) => {
            const answer = Promise.withResolvers<User>();
            server.rename = async () => answer.promise;
            const outdated = Promise.withResolvers<User>();
            server.read = async () => outdated.promise;
            const refetched = users.refetchQuery(client, { id: 1 });

            result.current.rename.mutate({ id: 1, name: 'New' });
            await waitFor(() => {
                expect(names()).to.deep.equal(['New', 'New']);
            });
            outdated.resolve({ id: 1, name: 'Old' });
            await refetched;

            expect(users.getQueryData(client, { id: 1 })?.name).to.equal('New');
            server.read = async () => ({ id: 1, name: 'New' });
            answer.resolve({ id: 1, name: 'New' });
            await waitFor(() => {
                expect(result.current.rename.isSuccess).to.equal(true);
            });
        }
    );
});
