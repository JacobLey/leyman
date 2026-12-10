import { createServer } from 'node:net';
import { Redis } from 'ioredis';

/**
 * Valkey every library shares, as the devcontainer's `valkey` sidecar and CI's service. Its own database, so a run
 * never sees another package's keys, and each run's keys have a prefix of their own.
 */
export const valkeyUrl = 'redis://valkey:6379/7';

const ignore = (): void => {};

/**
 * Check Valkey answers, before a report runs.
 *
 * @param url - Valkey to check
 * @rejects {Error} When it doesn't, with its error as the cause
 */
export const assertReachable = async (url: string): Promise<void> => {
    const connection = new Redis(url, {
        lazyConnect: true,
        enableOfflineQueue: false,
        maxRetriesPerRequest: 0,
        retryStrategy: () => null,
    });
    connection.on('error', ignore);
    try {
        await connection.connect();
        await connection.ping();
    } catch (error) {
        throw new Error(`Valkey isn't reachable at ${url}`, { cause: error });
    } finally {
        connection.disconnect();
    }
};

/**
 * A port nothing listens on, standing in for Valkey being down: connecting is refused at once, every time.
 *
 * @returns URL of it
 */
export const unreachableUrl = async (): Promise<string> => {
    const server = createServer();
    await new Promise<void>(resolve => {
        server.listen(0, '127.0.0.1', resolve);
    });
    const { port } = server.address() as { port: number };
    await new Promise(resolve => {
        server.close(resolve);
    });
    return `redis://127.0.0.1:${port}`;
};

/**
 * Counts the commands Valkey ran for named connections, from `CLIENT LIST`'s `tot-cmds`. A script counts once, and so
 * does each command it runs.
 */
export interface CommandCounter {
    /**
     * Commands run so far on every connection with this name.
     *
     * @param name - the connections' name
     * @returns the total
     * @throws {Error} When no connection has that name, which means the library didn't use the name it was given
     */
    readonly count: (name: string) => Promise<number>;
    readonly close: () => void;
}

/**
 * Open a connection of its own for reading `CLIENT LIST`, so counting adds nothing to what it counts.
 *
 * @param url - Valkey to count on
 * @returns a counter, to close once done
 */
export const commandCounter = async (url: string): Promise<CommandCounter> => {
    const admin = new Redis(url, { lazyConnect: true });
    await admin.connect();
    return {
        count: async name => {
            const list = (await admin.client('LIST')) as string;
            const counts = list
                .split('\n')
                .filter(line => line.split(' ').includes(`name=${name}`))
                .map(line => Number(/(?:^| )tot-cmds=(?<count>\d+)/v.exec(line)!.groups!.count));
            if (counts.length === 0) {
                throw new Error(`No connection is named ${name}`);
            }
            return counts.reduce((sum, count) => sum + count, 0);
        },
        close: () => {
            admin.disconnect();
        },
    };
};
