import { once } from 'node:events';
import { setTimeout } from 'node:timers/promises';
import { setFlagsFromString } from 'node:v8';
import { runInNewContext } from 'node:vm';
import PQueue from 'p-queue';
import { compose } from '@leyman/demo-fetch-middleware';
import { expect } from '@leyman/expect';
import { beforeEach, suite } from 'mocha-chain';
import { notesApiSend } from '#internal/lib/send.js';
import { listen } from '#test/helpers/serve.js';

/**
 * Collects garbage now, as a busy server does all the time.
 */
const collectGarbage = (): void => {
    setFlagsFromString('--expose-gc');
    (runInNewContext('gc') as () => void)();
};

suite('notesApiSend', () => {
    const withApi = beforeEach(async () => ({ api: await listen(), received: [] as string[] }));
    withApi.afterEach(async ({ api }) => {
        await api.close();
    });

    withApi.test(
        'Times only the send: attempts queued longer than the timeout still go once each',
        async ({ api, received }) => {
            api.use(request => {
                const { pathname } = new URL(request.url);
                received.push(pathname);
                return new Response('done');
            });
            const queue = new PQueue({ concurrency: 1 });
            const timeoutMs = 250;
            const send = notesApiSend({ queue, timeoutMs });
            // Something else holds the only slot, for longer than an attempt may take
            const held = Promise.withResolvers<void>();
            void queue.add(async () => held.promise);

            const responses = Promise.all(
                ['/a', '/b', '/c'].map(async path => send(new Request(`${api.url}${path}`)))
            );
            await setTimeout(timeoutMs * 2);
            held.resolve();

            const answered = await responses;
            expect(answered.map(({ status }) => status)).to.deep.equal([200, 200, 200]);
            expect(received.toSorted((a, b) => a.localeCompare(b))).to.deep.equal([
                '/a',
                '/b',
                '/c',
            ]);
        }
    );

    withApi.test('Sends again an attempt that takes too long', async ({ api, received }) => {
        api.use(async request => {
            received.push(request.method);
            if (received.length === 1) {
                // Never answers in time
                await new Promise(() => {});
            }
            return new Response('done');
        });
        const send = notesApiSend({ timeoutMs: 100 });

        const response = await send(new Request(api.url));

        expect(await response.text()).to.equal('done');
        expect(received).to.deep.equal(['GET', 'GET']);
    });

    suite('Once garbage was collected while an attempt waits for its answer', () => {
        const withHanging = withApi.beforeEach(({ api, received }) => {
            const arrived = new EventTarget();
            api.use(async request => {
                received.push(request.method);
                arrived.dispatchEvent(new Event('request'));
                return new Promise(() => {});
            });
            return { arrived };
        });

        withHanging.test('Stops, when its signal aborts', async ({ api, arrived, received }) => {
            const controller = new AbortController();
            const reason = new Error('Cancelled');
            const fetch = compose([], notesApiSend({ timeoutMs: 60_000 }));

            const sent = fetch(api.url, { signal: controller.signal });
            await once(arrived, 'request');
            collectGarbage();
            controller.abort(reason);

            await expect(sent).to.be.rejectedWith(reason);
            expect(received).to.deep.equal(['GET']);
        });

        withHanging.test('Still times out', async ({ api, arrived, received }) => {
            const send = notesApiSend({ timeoutMs: 100 });

            const sent = send(new Request(api.url, { method: 'POST' }));
            await once(arrived, 'request');
            collectGarbage();

            await expect(sent).to.be.rejectedWith(/timed out/v);
            expect(received).to.deep.equal(['POST']);
        });
    });
});
