import type { AddressInfo, Socket } from 'node:net';
import { once } from 'node:events';
import { connect, createServer } from 'node:net';

export interface FaultyProxy {
    readonly port: number;
    /**
     * Drops the connection in place of the next reply, once Valkey has run the command.
     */
    readonly dropNextReply: () => void;
    /**
     * Number of connections dropped so far.
     */
    readonly dropped: () => number;
    /**
     * Stops passing anything on, while every connection stays open.
     */
    readonly silence: () => void;
    readonly close: () => Promise<void>;
}

/**
 * A server in front of Valkey that can fail as a network does: lose a reply along with its connection, so that a client
 * that resends the command runs it twice, or go silent.
 *
 * @returns Proxy, listening on localhost
 */
export const faultyProxy = async (): Promise<FaultyProxy> => {
    let isDropping = false;
    let isSilent = false;
    let dropped = 0;
    const sockets = new Set<Socket>();
    const server = createServer(client => {
        const valkey = connect(6379, 'valkey');
        for (const [socket, other] of [
            [client, valkey],
            [valkey, client],
        ] as const) {
            sockets.add(socket);
            socket.on('close', () => {
                sockets.delete(socket);
                other.destroy();
            });
            // A dropped connection may also report an error, before it closes
            socket.on('error', () => {});
        }
        client.on('data', command => {
            if (!isSilent) {
                valkey.write(command);
            }
        });
        valkey.on('data', reply => {
            if (isDropping) {
                isDropping = false;
                dropped++;
                client.destroy();
            } else {
                client.write(reply);
            }
        });
    });
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    return {
        port: (server.address() as AddressInfo).port,
        dropNextReply: () => {
            isDropping = true;
        },
        dropped: () => dropped,
        silence: () => {
            isSilent = true;
        },
        close: async () => {
            for (const socket of sockets) {
                socket.destroy();
            }
            server.close();
            await once(server, 'close');
        },
    };
};
