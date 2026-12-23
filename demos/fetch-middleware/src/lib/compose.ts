import { keepUntilDone } from './keep.js';

/**
 * Sends a request and resolves with its response: `fetch`, with the input already a `Request`.
 */
export type Send = (request: Request) => Promise<Response>;

/**
 * Copies a request, body and all, to send it more than once.
 *
 * With `request.clone()` alone, aborting the request can stop reaching the copy: in Node.js, nothing keeps what links
 * them, not even the copy (https://github.com/nodejs/undici/issues/4068).
 *
 * @param request - To copy, its body not read yet
 * @returns The copy, which aborts when the request does
 */
export const copyRequest = (request: Request): Request =>
    new Request(request.clone(), { signal: request.signal });

/**
 * One concern of sending a request (a timeout, retries, auth...): it wraps the next `Send` in its own. A middleware
 * owns the request it's given, body and all: one that sends it more than once sends copies (`copyRequest`) until
 * the last send. `compose` keeps every request it passes on, so an abort reaches it for as long as it runs.
 */
export type Middleware = (next: Send) => Send;

/**
 * A `fetch` that sends each request through the middlewares in order: the first one wraps the rest.
 *
 * @param middlewares - What the request goes through, outermost first
 * @param send - What finally sends it
 * @returns The `fetch`
 */
export const compose = (
    middlewares: readonly Middleware[],
    send: Send = async request => fetch(request)
): typeof fetch => {
    let composed = send;
    for (const middleware of middlewares.toReversed()) {
        const next = composed;
        // Kept here, for every middleware, as an abort has to get through each copy they made
        composed = middleware(async request => keepUntilDone(request, next(request)));
    }
    return async (input, init) => {
        const request = new Request(input, init);
        return keepUntilDone([input, request], composed(request));
    };
};
