import type { AddressInfo, Socket } from 'node:net';
import { once } from 'node:events';
import { connect, createServer } from 'node:net';

export interface DroppingProxy {
    readonly port: number;
    /**
     * Drops the connection in place of the next reply, once Valkey has run the command.
     */
    readonly dropNextReply: () => void;
    /**
     * Number of connections dropped so far.
     */
    readonly dropped: () => number;
    readonly close: () => Promise<void>;
}

/**
 * A server in front of Valkey that can lose a reply along with its connection, as a failover or a network fault does.
 * A client that resends the command then runs it twice.
 *
 * @returns Proxy, listening on localhost
 */
export const droppingProxy = async (): Promise<DroppingProxy> => {
    let isDropping = false;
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
            valkey.write(command);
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
        close: async () => {
            for (const socket of sockets) {
                socket.destroy();
            }
            server.close();
            await once(server, 'close');
        },
    };
};
