export interface FakeFetch {
    /**
     * URLs whose response body was cancelled, rather than read, in order.
     */
    cancelled: string[];
    /**
     * Headers of each request, in order.
     */
    headers: Headers[];
    /**
     * URLs requested, in order.
     */
    requested: string[];
    restore: () => void;
}

/**
 * Replace `globalThis.fetch` with one that serves each URL from a map, so tests can use any host.
 * A URL in `responses` is answered with the response it makes, one in `schemas` as JSON, one in
 * `redirects` as a `302` to its target, and anything else as a `404`. A redirect's or a `404`'s body
 * records its URL in `cancelled` if it is cancelled.
 *
 * @param routes - URLs to serve
 * @param routes.schemas - schema text by URL
 * @param [routes.redirects] - where to redirect, by URL
 * @param [routes.responses] - makes the whole response, by URL
 * @returns URLs requested, their headers, and a function to restore `fetch`
 */
export const fakeFetch = (routes: {
    redirects?: Readonly<Record<string, string>>;
    responses?: Readonly<Record<string, () => Response>>;
    schemas: Readonly<Record<string, string>>;
}): FakeFetch => {
    const original = fetch;
    const headers: Headers[] = [];
    const requested: string[] = [];
    const cancelled: string[] = [];
    const unreadBody = (url: string): ReadableStream =>
        new ReadableStream({
            cancel: () => {
                cancelled.push(url);
            },
        });
    // eslint-disable-next-line unicorn/no-global-object-property-assignment -- genever calls the global fetch, and tests serve any host
    globalThis.fetch = async (input, init) => {
        const { href: url } = new URL(input instanceof Request ? input.url : input);
        requested.push(url);
        headers.push(new Headers(init?.headers));
        const response = routes.responses?.[url];
        if (response) {
            return response();
        }
        const location = routes.redirects?.[url];
        if (location !== undefined) {
            return new Response(unreadBody(url), { headers: { location }, status: 302 });
        }
        const schema = routes.schemas[url];
        return schema === undefined
            ? new Response(unreadBody(url), { status: 404 })
            : new Response(schema, { headers: { 'content-type': 'application/json' } });
    };
    return {
        cancelled,
        headers,
        requested,
        restore: () => {
            // eslint-disable-next-line unicorn/no-global-object-property-assignment -- restores the original
            globalThis.fetch = original;
        },
    };
};
