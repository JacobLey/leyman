import type { Redis } from 'ioredis';
import type { Binding } from 'haywire';
import { memoryDriver } from 'bentocache/drivers/memory';
import { redisBusDriver } from 'bentocache/drivers/redis';
import { bind } from 'haywire';
import { memoryTierId, valkeyConnectionId } from './ids.js';

export interface MemoryTierOptions {
    /**
     * Most entries each instance keeps in memory, least recently used dropped first.
     */
    readonly maxItems: number;
}

/**
 * Every read goes to Valkey.
 */
export const noMemoryTierBinding = bind(memoryTierId).withInstance(store => store);

/**
 * Each instance keeps copies in memory, in front of Valkey. When a key changes, other instances keep serving
 * their copy until it expires.
 *
 * @param options - Size of the memory tier
 * @returns Binding for `memoryTierId`
 */
export const memoryTierBinding = (
    options: MemoryTierOptions
): Binding<typeof memoryTierId, [], false> =>
    bind(memoryTierId).withInstance(store => store.useL1Layer(memoryDriver(options)));

/**
 * BentoCache's bus over Valkey pub/sub, which can be closed at any moment.
 *
 * BentoCache subscribes in the background and ignores the outcome, so closing the bus before Valkey has answered rejects
 * a promise nobody handles, which ends the process (https://github.com/Julien-R44/bentocache/pull/129). Here that
 * rejection is dropped. Any other failure to subscribe still rejects, as this instance would never hear that a key
 * changed.
 *
 * @param connection - The app's connection. The bus uses duplicates of it
 * @returns The bus, to pass to BentoCache's `useBus`
 */
// @drop-when released https://github.com/Julien-R44/bentocache/pull/129 tagged bentocache@*
export const closableBusDriver = (connection: Redis): ReturnType<typeof redisBusDriver> => {
    const driver = redisBusDriver({ connection });
    return {
        ...driver,
        factory: config => {
            const transport = driver.factory(config);
            const subscribe = transport.subscribe.bind(transport);
            const disconnect = transport.disconnect.bind(transport);
            let isClosing = false;
            transport.subscribe = async (channel, handler) => {
                try {
                    await subscribe(channel, handler);
                } catch (error) {
                    if (!isClosing) {
                        throw error;
                    }
                }
            };
            transport.disconnect = async () => {
                isClosing = true;
                await disconnect();
            };
            return transport;
        },
    };
};

/**
 * Each instance keeps copies in memory, and drops them when the key is written, expired or invalidated by any
 * instance, through Valkey pub/sub on the app's connection.
 *
 * @param options - Size of the memory tier
 * @returns Binding for `memoryTierId`
 */
export const syncedMemoryTierBinding = (
    options: MemoryTierOptions
): Binding<typeof memoryTierId, [typeof valkeyConnectionId], false> =>
    bind(memoryTierId)
        .withDependencies([valkeyConnectionId])
        .withProvider(
            connection => store =>
                store
                    .useL1Layer(memoryDriver(options))
                    // The bus subscribes on duplicates of the connection, which it closes when the cache disconnects.
                    // The connection itself is left as it was.
                    .useBus(closableBusDriver(connection))
        );
