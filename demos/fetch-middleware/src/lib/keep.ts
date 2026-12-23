/**
 * What each response body keeps: a body is reachable for as long as it is being received, even when only its reader is
 * held, and so is what it keeps.
 */
// @drop-when released https://github.com/nodejs/undici/pull/6260 tagged v8.*
const kept = new WeakMap<ReadableStream, unknown[]>();

/**
 * Keeps a request reachable until it is done with: until its response, and then until the response's body is.
 *
 * In Node.js, an abort only gets from a signal to a `Request` made with it, and from that to a copy, while each of them
 * is reachable, and nothing else keeps them: not even `fetch`, for the request it is sending
 * (https://github.com/nodejs/node/issues/55428). So once garbage was collected, aborting would stop nothing.
 * Not needed on a Node.js whose undici has https://github.com/nodejs/undici/pull/6260.
 *
 * @param request - To keep
 * @param responding - Its response
 * @returns The response
 */
export const keepUntilDone = async (
    request: unknown,
    responding: Promise<Response>
): Promise<Response> => {
    const response = await responding;
    if (response.body) {
        kept.set(response.body, [request, kept.get(response.body)]);
    }
    return response;
};
