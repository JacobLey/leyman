import type { Socket } from 'node:net';
import { createServer } from 'node:net';
import { Redis } from 'ioredis';
import pDefer from 'p-defer';
import { createReadThroughCache } from '@leyman/demo-read-through-cache';
import { expect } from '@leyman/expect';
import { suite, test } from 'mocha-chain';
import { closableBusDriver } from '#internal/lib/memory-tier.js';

/**
 * A connection that fails every command at once, as do its duplicates, and stops at the first failure to connect: the
 * bus gives no way to close duplicates that keep trying.
 *
 * @returns Connection, never connected
 */
const failingValkey = (): Redis =>
    new Redis({
        host: '127.0.0.1',
        port: 1,
        lazyConnect: true,
        enableOfflineQueue: false,
        retryStrategy: () => null,
    });

suite('closableBusDriver', () => {
    test('Rejects when it cannot subscribe', async () => {
        const transport = closableBusDriver(failingValkey()).factory({});

        await expect(transport.subscribe('channel', () => {})).to.be.rejectedWith(Error);
    });

    test('Ignores a subscription cut short by closing', async () => {
        const transport = closableBusDriver(failingValkey()).factory({});

        // Not connected, so it can't say goodbye to Valkey either
        const closing = Promise.allSettled([transport.disconnect()]);
        await transport.subscribe('channel', () => {});
        await closing;
    });

    test('A cache closes while its bus still subscribes', async () => {
        // Takes connections, and never answers. The bus opens two of its own: one to publish, one to subscribe
        const sockets: Socket[] = [];
        const opened = pDefer();
        const server = createServer(socket => {
            sockets.push(socket);
            if (sockets.length === 3) {
                opened.resolve();
            }
        });
        const listening = pDefer();
        server.listen(0, '127.0.0.1', () => {
            listening.resolve();
        });
        await listening.promise;
        const { port } = server.address() as { port: number };
        const connection = new Redis({ port, host: '127.0.0.1', retryStrategy: () => null });
        // Every connection is reported lost below
        connection.on('error', () => {});
        const { cache, close } = createReadThroughCache({
            connection,
            prefix: 'closing',
            ttlMs: 1000,
            memory: { maxItems: 1, sync: true },
        });
        const reading = cache.get('key', async () => 'value');
        await opened.promise;

        const closing = close();
        connection.disconnect();
        for (const socket of sockets) {
            socket.destroy();
        }

        // Valkey never answers QUIT either. A subscription left to reject unhandled would fail this test
        await Promise.allSettled([closing, reading]);
        await new Promise(resolve => {
            server.close(resolve);
        });
    });
});
