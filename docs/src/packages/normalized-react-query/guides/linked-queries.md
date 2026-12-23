---
description: Declare the queries a result leads to with propagate() and link(), so they load in parallel instead of in a waterfall.
---

# Linked queries

Data is often related (a book has an author, a list has its items). Loading the related data in the component that shows it creates a waterfall. The author's request can't start until the book has loaded, and the author component has rendered.

`.propagate()` declares the relationship next to the query, once. Inside it, `.link()` starts loading another resource, and returns a `Linked` reference to it:

```ts
interface Author {
    name: string;
}
interface Book {
    title: string;
    authorId: number;
}
declare const getAuthor: (id: number) => Promise<Author>;
declare const getBook: (id: number) => Promise<Book>;
// ---cut---
import { resource } from 'normalized-react-query';

export const authors = resource({
    key: ({ authorId }: { authorId: number }) => ['authors', authorId],
    queryFn: ({ params }) => getAuthor(params.authorId),
});

export const books = resource({
    key: ({ bookId }: { bookId: number }) => ['books', bookId],
    queryFn: ({ params }) => getBook(params.bookId),
}).propagate(book => ({
    ...book,
    author: authors.link({ authorId: book.authorId }),
}));
```

As soon as a book loads, wherever it's loaded from (a hook, `.query()`, a prefetch), its author starts loading too. `propagate` returns a new resource, with the same key and cache entry, whose data has the extra `author` field.

## Read a linked query

The book's `author` is a `Linked` reference. Pass it to a `useNormalizedPrefetched*` hook, which reads the query it refers to:

```ts
interface Author {
    name: string;
}
interface Book {
    title: string;
    authorId: number;
}
declare const getAuthor: (id: number) => Promise<Author>;
declare const getBook: (id: number) => Promise<Book>;
import { resource } from 'normalized-react-query';
const authors = resource({
    key: ({ authorId }: { authorId: number }) => ['authors', authorId],
    queryFn: ({ params }) => getAuthor(params.authorId),
});
const books = resource({
    key: ({ bookId }: { bookId: number }) => ['books', bookId],
    queryFn: ({ params }) => getBook(params.bookId),
}).propagate(book => ({ ...book, author: authors.link({ authorId: book.authorId }) }));
// ---cut---
import type { LinkOf } from 'normalized-react-query';
import {
    useNormalizedPrefetchedSuspenseQuery,
    useNormalizedSuspenseQuery,
} from 'normalized-react-query';

export const useBookTitle = (bookId: number) => {
    const { data: book } = useNormalizedSuspenseQuery(books, { bookId });
    return { title: book.title, author: book.author };
};

// In the author's component, given `book.author`
export const useAuthorName = (linked: LinkOf<typeof authors>) =>
    useNormalizedPrefetchedSuspenseQuery(linked).data.name;
```

`LinkOf<typeof authors>` types a prop that takes the link. A link that may be missing (e.g. `book.coAuthor ? coAuthors.link(...) : null`) is read with `useNormalizedNullablePrefetchedSuspenseQuery`, which returns `null` for `null` or `skipToken`.

## Rules for links

- `.link()` only works inside a `propagate` callback, and throws anywhere else. To start loading outside one, use `.prefetchQuery()` or `useNormalizedPrefetchQuery()`, which return a `Linked` too.
- Links aren't stored in the cache. The cache holds the plain data, and `propagate` runs again when the data is read, like a `select`. That keeps the cache serializable, for [server rendering](/packages/normalized-react-query/guides/server-rendering).
- Linking the same query twice is safe. TanStack dedupes the requests.
- A linked resource can link further. The book's author can link to their publisher, and so on.
- Links can form a cycle: an author can link to their books, and each book back to its author. Loading a query follows every link below it, and propagates each query it reaches once, so a cycle ends.
- A link is the same object each time the data is read, for as long as its query stays in the cache and its params don't change. So a list item that holds a link only re-renders, when memoized, once its own data changes.
- A link whose request failed is tried once more when a hook reads the parent's data again, then left alone. Whoever reads the link still loads it as any TanStack query, as does the next `.query()` of the parent.
- `.link(params, options)` takes the options of `queryClient.query`, plus `revalidateIfStale` and `isolateErrors`. A link reads cached data as it is: `staleTime` only decides whether `revalidateIfStale` (on by default when the parent loads through `.query()` or `.prefetchQuery()` without `awaitLinks`) refetches it in the background. When `isolateErrors` is `true`, a failure of that link doesn't fail a parent loaded with `awaitLinks`. It doesn't take `initialData`: to fill a linked query from the parent's data, [populate it](#fill-linked-queries-from-the-parent) instead.

## Lists

A propagated value can be anything, including a list of links. For a page of users, link each one's detail query, so opening any of them is instant:

```ts
interface User {
    id: number;
    name: string;
}
declare const getUser: (id: number) => Promise<User>;
declare const listUsers: () => Promise<User[]>;
// ---cut---
import { resource } from 'normalized-react-query';

const users = resource({
    key: ({ id }: { id: number }) => ['users', id],
    queryFn: ({ params }) => getUser(params.id),
});

export const userList = resource({
    key: ['users', 'list'],
    queryFn: () => listUsers(),
}).propagate(list => list.map(user => ({ ...user, detail: users.link({ id: user.id }) })));
```

## Fill linked queries from the parent

Often the parent's response already holds the linked data: a list endpoint that returns every user in full. Linking each user's detail query would fetch every one of them again.

Instead, the parent's `queryFn` stores each user in its own query with `.populate()`, which returns the params to link. The list's cache entry holds only those params, and each user's data lives in one place, its own query:

```ts
interface User {
    id: number;
    name: string;
}
declare const getUser: (id: number) => Promise<User>;
declare const listUsers: () => Promise<User[]>;
// ---cut---
import { QueryClient } from '@tanstack/react-query';
import { resource } from 'normalized-react-query';

const users = resource({
    key: ({ id }: { id: number }) => ['users', id],
    queryFn: ({ params }) => getUser(params.id),
});

export const userList = resource({
    key: ['userList'],
    queryFn: async ({ client }) => {
        const list = await listUsers();
        return list.map(user => users.populate(client, { id: user.id }, user));
    },
}).propagate(list => list.map(params => users.link(params)));

export const queryClient = new QueryClient();
// How long a user's copy stays fresh, wherever it came from
queryClient.setQueryDefaults(['users'], { staleTime: 60_000 });
```

Each link finds its user cached and fresh, so nothing is fetched. Every fetch of the list writes its users again, timestamped by that fetch. The queries are written on the server too, so [server rendering](/packages/normalized-react-query/guides/server-rendering) dehydrates them with the list.

- **Set the users' `staleTime`.** TanStack's default of `0` makes cached data stale at once, so a `.query()` of the list, or a component that mounts, would refetch every user it just populated. `setQueryDefaults` on the users' key covers every path at once. A `staleTime` on the link only covers its background refetch.
- **The last write wins.** A user's own fetch that resolves after the list replaces the list's copy. The list's response replaces anything written to a user while the list was in flight, such as a mutation's result.
- **Populated queries are garbage-collected on their own.** Like any unused query, a user that nothing reads is removed after its `gcTime`, while the list may stay cached. A link then fetches that user by its own `queryFn`, so it still needs a working one.

### Update it everywhere at once

With each user stored once, an optimistic update is one write to that user's query. The list, the user's own page and anything else that reads the user show the new name, and there is no copy inside the list to find and change too:

```ts
interface User {
    id: number;
    name: string;
}
declare const getUser: (id: number) => Promise<User>;
declare const renameUser: (change: { id: number; name: string }) => Promise<User>;
import { resource } from 'normalized-react-query';
const users = resource({
    key: ({ id }: { id: number }) => ['users', id],
    queryFn: ({ params }) => getUser(params.id),
});
// ---cut---
import { useMutation } from '@tanstack/react-query';

export const useRenameUser = () =>
    useMutation({
        mutationFn: renameUser,
        onMutate: async ({ id, name }, { client }) => {
            // A response already on its way holds the old name, and would replace the new one
            await users.cancelQuery(client, { id });
            const previous = users.getQueryData(client, { id });
            users.setQueryData(client, { id }, user => user && { ...user, name });
            return previous;
        },
        onError: (_error, { id }, previous, { client }) => {
            users.setQueryData(client, { id }, previous);
        },
        // Whichever way it went, the server has the last word
        onSettled: async (_user, _error, { id }, _previous, { client }) =>
            users.invalidateQuery(client, { id }),
    });
```

The steps are [TanStack's own](https://tanstack.com/query/latest/docs/framework/react/guides/optimistic-updates), with the key and the user's type taken from the resource. If the list may be refetching at that moment, cancel it the same way, since its response writes its users as well.
