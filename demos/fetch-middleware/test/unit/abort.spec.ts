import type { ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { setTimeout } from 'node:timers/promises';
import { setFlagsFromString } from 'node:v8';
import { runInNewContext } from 'node:vm';
import { bearer, compose, kySend } from '@leyman/demo-fetch-middleware';
import { expect } from '@leyman/expect';
import { beforeEach, suite } from 'mocha-chain';

/**
 * Collects everything nothing refers to, as a busy process does all the time. A weak reference that was just read
 * lasts until the end of its task, so each collection has a task of its own.
 */
const collectGarbage = async (): Promise<void> => {
    setFlagsFromString('--expose-gc');
    const gc = runInNewContext('gc') as () => void;
    for (let collected = 0; collected < 4; collected++) {
        await setTimeout(1);
        gc();
    }
};

const authorized = (origin: string) =>
    bearer({ token: async () => 'old', renew: async () => 'new' }, { origin });

const ky = () => kySend({ retry: { limit: 1, delay: () => 0, statusCodes: [503] } });

/**
 * What each `fetch` is made of, and the statuses the API answers before the request it is left running.
 */
const cases = [
    ['no middleware', () => compose([]), []],
    ['bearer', (origin: string) => compose([authorized(origin)]), []],
    ['bearer, its token refused', (origin: string) => compose([authorized(origin)]), [401]],
    ['kySend', () => compose([], ky()), []],
    ['kySend, on a retry', () => compose([], ky()), [503]],
    ['bearer and kySend', (origin: string) => compose([authorized(origin)], ky()), []],
    [
        'bearer and kySend, on a retry with a new token',
        (origin: string) => compose([authorized(origin)], ky()),
        [401, 503],
    ],
] as const;

suite('Aborting a request after garbage was collected', () => {
    const withApi = beforeEach(async () => {
        const answers: number[] = [];
        let answered = 0;
        const running = Promise.withResolvers<ServerResponse>();
        const server = createServer((_, response) => {
            const status = answers[answered];
            answered++;
            if (status === undefined) {
                running.resolve(response);
            } else {
                response.writeHead(status).end();
            }
        }).listen(0, '127.0.0.1');
        await once(server, 'listening');
        const { port } = server.address() as AddressInfo;
        return {
            answers,
            server,
            running: running.promise,
            url: `http://127.0.0.1:${port}`,
            controller: new AbortController(),
        };
    });
    withApi.afterEach(({ server }) => {
        server.close();
        server.closeAllConnections();
    });

    for (const [name, create, statuses] of cases) {
        withApi.test(
            `Stops it before its answer, with ${name}`,
            async ({ answers, controller, running, url }) => {
                answers.push(...statuses);

                const stopped = expect(create(url)(url, { signal: controller.signal })).to.be
                    .rejected;
                const response = await running;
                await collectGarbage();
                controller.abort();

                await once(response, 'close');
                await stopped;
            }
        );

        withApi.test(
            `Stops it while its body is read, with ${name}`,
            async ({ answers, controller, running, url }) => {
                answers.push(...statuses);

                // Only the reader is kept, as by whoever reads the body in a loop
                const readerOf = async (sent: Promise<Response>) => {
                    const { body } = await sent;
                    return body!.getReader();
                };
                const reading = readerOf(create(url)(url, { signal: controller.signal }));
                const response = await running;
                response.write('first');
                const reader = await reading;
                await reader.read();
                const stopped = expect(reader.read()).to.be.rejected;
                await collectGarbage();
                controller.abort();

                await once(response, 'close');
                await stopped;
            }
        );
    }

    withApi.test('Stops one that was given as a Request', async ({ controller, running, url }) => {
        const stopped = expect(compose([])(new Request(url, { signal: controller.signal }))).to.be
            .rejected;
        const response = await running;
        await collectGarbage();
        controller.abort();

        await once(response, 'close');
        await stopped;
    });
});
