import type { LeaseCacheConnection } from 'lease-cache';
import { GlideClient, Script } from '@valkey/valkey-glide';
import { Redis } from 'ioredis';
import { Redis as Valkey } from 'iovalkey';
import { createClient } from 'redis';

/**
 * The devcontainer runs Valkey as a sidecar under this hostname, and Dagger binds its service under the same one.
 */
const valkey = { host: 'valkey', port: 6379 };
const database = 5;

export interface ConnectOptions {
    readonly host: string;
    readonly port: number;
    /**
     * How long a command waits for Valkey, in milliseconds.
     */
    readonly limitMs: number;
}

export interface TestClient {
    readonly connection: LeaseCacheConnection;
    readonly close: () => Promise<void>;
}

export interface ClientFactory {
    readonly name: string;
    /**
     * Connects to the test server, unless told otherwise.
     */
    readonly connect: (options?: Partial<ConnectOptions>) => Promise<TestClient>;
}

/**
 * Splits `eval`'s arguments into keys and the rest, as clients with an options object want them.
 *
 * @param numKeys - How many of `args` are keys
 * @param args - Keys, then arguments
 * @returns Keys and arguments, as strings
 */
const splitArgs = (
    numKeys: number,
    args: readonly (number | string)[]
): { keys: string[]; rest: string[] } => {
    const strings = args.map(String);
    return { keys: strings.slice(0, numKeys), rest: strings.slice(numKeys) };
};

const defaults: ConnectOptions = { ...valkey, limitMs: 500 };

/**
 * Commands report their own failures. A connection's errors are only here so that clients don't throw or log them.
 */
const ignoreError = (): void => {};

/**
 * Every client the README documents, with the options it shows. ioredis and iovalkey fit as they are; node-redis and
 * Valkey GLIDE through the adapters the README shows.
 */
export const clients: readonly ClientFactory[] = [
    {
        name: 'ioredis',
        connect: async (options?: Partial<ConnectOptions>): Promise<TestClient> => {
            const { limitMs, ...address } = { ...defaults, ...options };
            const client = new Redis({ ...address, db: database, commandTimeout: limitMs });
            client.on('error', ignoreError);
            return {
                connection: client,
                close: async () => {
                    client.disconnect();
                },
            };
        },
    },
    {
        name: 'iovalkey',
        connect: async (options?: Partial<ConnectOptions>): Promise<TestClient> => {
            const { limitMs, ...address } = { ...defaults, ...options };
            const client = new Valkey({ ...address, db: database, commandTimeout: limitMs });
            client.on('error', ignoreError);
            return {
                connection: client,
                close: async () => {
                    client.disconnect();
                },
            };
        },
    },
    {
        name: 'node-redis',
        connect: async (options?: Partial<ConnectOptions>): Promise<TestClient> => {
            const { host, port, limitMs } = { ...defaults, ...options };
            const client = createClient({
                url: `redis://${host}:${port}/${database}`,
                commandOptions: { timeout: limitMs },
                pingInterval: limitMs * 2,
                socket: {
                    socketTimeout: limitMs * 4,
                    reconnectStrategy: retries => Math.min(retries * 50, 2000),
                },
            });
            client.on('error', ignoreError);
            await client.connect();
            const connection: LeaseCacheConnection = {
                eval: async (script, numKeys, ...args) => {
                    const { keys, rest } = splitArgs(numKeys, args);
                    return client.eval(script, { keys, arguments: rest });
                },
            };
            return {
                connection,
                close: async () => {
                    client.destroy();
                },
            };
        },
    },
    {
        name: 'Valkey GLIDE',
        connect: async (options?: Partial<ConnectOptions>): Promise<TestClient> => {
            const { limitMs, ...address } = { ...defaults, ...options };
            const client = await GlideClient.createClient({
                addresses: [address],
                databaseId: database,
                requestTimeout: limitMs,
            });
            // GLIDE loads each script once and runs it by hash. Scripts must be released, so keep one per source.
            const scripts = new Map<string, Script>();
            const connection: LeaseCacheConnection = {
                eval: async (code, numKeys, ...args) => {
                    let script = scripts.get(code);
                    if (!script) {
                        script = new Script(code);
                        scripts.set(code, script);
                    }
                    const { keys, rest } = splitArgs(numKeys, args);
                    return client.invokeScript(script, { keys, args: rest });
                },
            };
            return {
                connection,
                close: async () => {
                    for (const script of scripts.values()) {
                        script.release();
                    }
                    client.close();
                },
            };
        },
    },
];
