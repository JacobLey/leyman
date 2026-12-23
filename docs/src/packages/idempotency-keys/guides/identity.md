---
description: What makes two requests the same key (scope, operation and the Idempotency-Key header) and what a reused key must match (the fingerprint).
---

# Keys, scope and operation

Each key has an identity, and each request has a fingerprint. The identity says which record a request claims, and the fingerprint says whether it is the same request as the one that claimed it first.

## Identity

The identity is `(scope, operation, key)`:

| Part        | Given by   | What it is                                                                                                 |
| ----------- | ---------- | ---------------------------------------------------------------------------------------------------------- |
| `scope`     | You        | Who is calling, such as a user or tenant id. Required, not empty. One caller's keys never touch another's. |
| `operation` | You        | Optional: any non-empty name, such as an OpenAPI `operationId` or a route name.                            |
| `key`       | The client | The `Idempotency-Key` header.                                                                              |

With an `operation`, the same key on another operation is another key. Without one, a key is one key across everything the scope calls, so reusing it on another endpoint is a `422`. Pick one approach and keep it, because changing it changes every identity, so a retry across the change runs again.

```ts
import type { IdempotencyKeys } from 'idempotency-keys';

declare const keys: IdempotencyKeys;
declare const request: Request;
declare const tenantId: string;
declare const run: (request: Request) => Promise<Response>;
// ---cut---
// A key from one tenant on createInvoice, apart from the same key on any other operation
await keys.handle(request, { scope: tenantId, operation: 'createInvoice' }, run);
```

Take the scope from authentication rather than from the request body, because the scope is what keeps one caller from replaying another's response.

## The header

The key is the `Idempotency-Key` header's value: 1 to 255 characters, each from `0x20` (space) to `0x7E`. A value in quotes is a Structured Field String ([RFC 9651](https://www.rfc-editor.org/rfc/rfc9651#section-3.3.3)), as the IETF draft writes it (`Idempotency-Key: "8e03978e-40d5-43e8-bc93-6894a57f9324"`), and the key is its content. Any other value is the key as it is, so a client sending a bare UUID works too.

A key that can't be read is a `400`. So is a repeated header, because an unquoted key can't hold a comma and a quoted one can't be followed by more, so the values joined by `, ` are never one key.

A request without the header runs as it would without the library, unless `required: true`, which makes it a `400`.

## Fingerprint

A reused key must match the request that first used it. Otherwise the request gets a `422` instead of the first request's response. `handle()` fingerprints:

- the method (`POST`, and so on);
- the path and query of `request.url` (`/notes?draft=1`; `/notes?` is `/notes`), without the origin or fragment;
- the headers named in `fingerprintHeaders`, in any case;
- the body, except for a `GET` or `HEAD` request, which `fetch` can't give one.

No header is in the fingerprint unless you name it. Name the ones that change what the handler does, such as `Content-Type` when the handler accepts several, or `Accept-Language` when the response depends on it:

```ts
import type { IdempotencyStore } from 'idempotency-keys';

declare const store: IdempotencyStore;
declare const report: (error: unknown) => void;
// ---cut---
import { IdempotencyKeys } from 'idempotency-keys';

const keys = new IdempotencyKeys({
    store,
    fingerprintHeaders: ['content-type'],
    onError: report,
});
```

A named header's value must be Latin-1 (every character at most `U+00FF`), as HTTP allows, and anything else throws `IdempotencyKeysHeaderValueError`.

A named `host` is the request's `Host` header. For a request whose target is in absolute form (`POST http://host/notes`), HTTP has the server take the target's authority instead of the `Host` header received ([RFC 9112, section 3.2.2](https://www.rfc-editor.org/rfc/rfc9112#section-3.2.2)), so whatever builds the `Request` must put that authority there, as received and without any userinfo, for the fingerprint to match a Go server's.

Node.js's `fetch` (undici 8 and later) upper-cases a `query` method, which the [Fetch Standard](https://fetch.spec.whatwg.org/#concept-method-normalize) doesn't, so on Node.js `handle()` hashes it as `QUERY`, where a Go server hashes `query`.

A mismatch is answered at once, without waiting on the request that holds the key, and without disturbing it.

The body is the raw bytes, so two JSON bodies that differ only in key order or whitespace are two requests. Clients retrying a request should send the same bytes again.

A `multipart/form-data` body is the case to watch. `fetch` separates its parts with a random boundary, so a form built again never has the same bytes, and in most runtimes neither does the same `FormData` passed to `fetch` twice. The retry then gets a `422`. The client has to serialize the form once, and send those bytes with every attempt:

```ts
declare const form: FormData;
// ---cut---
const serialized = new Response(form);
const contentType = serialized.headers.get('content-type')!;
const body = await serialized.arrayBuffer();

const send = async (key: string): Promise<Response> =>
    fetch('/uploads', {
        method: 'POST',
        // The boundary is in the content type
        headers: { 'idempotency-key': key, 'content-type': contentType },
        body,
    });
```
