# demo-openapi-client

A typed client for the [OpenAPI demo](../README.md)'s notes API, with types imported from the spec through a content mapper and routes read from `openapi.json` at runtime.

## Example

<!-- twoslash
declare const process: { env: Record<string, string | undefined> };
-->
```ts
import { NotesClient } from '@leyman/demo-openapi-client';

const client = new NotesClient({ baseUrl: 'http://localhost:3000', token: process.env.NOTES_TOKEN });

const created = await client.call('createNote', { body: { title: 'Dolly', body: 'A sheep' } });
switch (created.status) {
    case 201:
        console.log(created.body.id); // `body` is a `Note`
        break;
    case 400:
    case 401:
    case 403:
    case 409:
    case 413:
    case 422:
        console.error(created.body.message); // `body` is an `ApiError`
        break;
}
```

## How it works

- The types come from the spec. `import type { Operations } from '@leyman/demo-openapi-spec/notes.openapi.yaml'` is typed by [genever-content-mapper](../../../apps/genever-content-mapper) as `tsc` runs (the types are genever's, see [genever's OpenAPI guide](https://jacobley.github.io/leyman/packages/genever/guides/openapi)), so no file is generated or committed. This needs TypeScript 7.1 (the package is on its beta, `catalog:typescript-next`). `tsconfig.json` registers the mapper for `.openapi.yaml` in `contentMappers`, `package.json` trusts it in `trustedContentMappers`, and the `tsc` targets run [trusted-tsc](../../../apps/trusted-tsc), which runs `tsc` with the mapper in Node's permission sandbox. `OperationInput<Id>` and `OperationResult<Id>` are mapped from genever's `Operations`. An operation's `path`, `query` and `header` parameters and its `body` only appear if it has them, and the result is a union of every documented `{ status, body }`, so a `switch` on `status` narrows `body`.
- An optional `query` or `header` parameter may be `undefined`, which leaves it out, so a caller can pass on what it has. A required one may not.
- The routes come from the spec too. The method and path of each operation, and the statuses it documents, are read from `openapi.json` when the module loads. Only the types are generated, so there's no generated runtime code to keep in sync.
- There's one generic `call` rather than a method per operation, so a new operation in the spec works as soon as the spec package is rebuilt.
- Header parameters are sent as headers. `createNote`'s optional `Idempotency-Key` makes a retry safe, as long as you send the same key with every retry of one note, and a new one for the next note:

  <!-- twoslash
  import type { NotesClient } from '@leyman/demo-openapi-client';

  declare const client: NotesClient;
  -->

  ```ts
  const key = crypto.randomUUID();
  const created = await client.call('createNote', {
      body: { title: 'Dolly', body: 'A sheep' },
      header: { 'Idempotency-Key': key },
  });
  ```

- A list comes a page at a time. `nextCursor` is where the next page starts, and is missing on the last one:

  <!-- twoslash
  import type { NotesClient } from '@leyman/demo-openapi-client';

  declare const client: NotesClient;
  -->

  ```ts
  const titles: string[] = [];
  let cursor: string | undefined;
  do {
      const listed = await client.call('listNotes', { query: { limit: 100, cursor } });
      if (listed.status !== 200) {
          throw new Error(listed.body.message);
      }
      titles.push(...listed.body.items.map(({ title }) => title));
      cursor = listed.body.nextCursor;
  } while (cursor !== undefined);
  ```

- The token can be a function, which is called before every request, so a token that expires can be refreshed rather than fixed at startup.
- `call` takes a `signal` in its third argument, so a caller that no longer needs the answer (its own request was cancelled, say) stops waiting for it, retries included.
- A status the spec doesn't document (say, a 500) throws `NotesClientUnexpectedStatusError`, rather than being returned as if it matched a type. A documented status whose body isn't JSON (a proxy's own `403` page) throws `NotesClientInvalidResponseError`, with the operation and the status.
- A response's body isn't checked against the schema. The server validates every response before sending it, so the type is its promise, and a client that also checked would fail when the API adds a property. A client of an API you don't trust to keep its promise should validate.
- An empty path parameter, `.` or `..` throws `NotesClientPathParameterError`. A URL drops or resolves those segments, even percent-encoded, so `getNote` would have asked for another path.

Every error the client throws itself extends `NotesClientError`. When the request fails, `call` rejects with whatever `fetch` did.

An input the spec doesn't allow is a type error:

<!-- twoslash
import type { NotesClient } from '@leyman/demo-openapi-client';

declare const client: NotesClient;
// @errors: 2353
-->
```ts
await client.call('getNote', { path: { noteId: 'abc' }, body: { title: 'Dolly' } });
```

## Options

| Option    | Default            | Description                                                                                                                                   |
| --------- | ------------------ | --------------------------------------------------------------------------------------------------------------------------------------------- |
| `baseUrl` | —                  | Where the API is served. Paths in the spec are appended to its path.                                                                          |
| `token`   | —                  | Bearer token, or a function returning one (called before each request). Every operation needs a token: pass this, or a `fetch` that adds one. |
| `fetch`   | `globalThis.fetch` | Makes the requests, e.g. one with retries or a renewed token, from [fetch-middleware](../../fetch-middleware).                                |

## Testing

Unit tests use a `fetch` that records each request and answers with a canned response, and one test uses the real `fetch` against a local HTTP server. The server's tests use this client against the real service.
