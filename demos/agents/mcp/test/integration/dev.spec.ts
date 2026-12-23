import type { AddressInfo } from 'node:net';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createServer } from 'node:net';
import { fileURLToPath } from 'node:url';
import { expect } from '@leyman/expect';
import { beforeEach, suite } from 'mocha-chain';
import { userTokens } from 'oauth-dev-server';
import { connectAgent } from '#test/helpers/agent.js';

/**
 * The first of three ports in a row that nothing listens on.
 *
 * @returns It
 */
const freePorts = async (): Promise<number> => {
    const servers = [createServer(), createServer(), createServer()] as const;
    try {
        servers[0].listen(0, '127.0.0.1');
        await once(servers[0], 'listening');
        const { port } = servers[0].address() as AddressInfo;
        for (const [offset, server] of servers.slice(1).entries()) {
            server.listen(port + offset + 1, '127.0.0.1');
            await once(server, 'listening');
        }
        return port;
    } catch {
        // One of the next two is taken
        return await freePorts();
    } finally {
        for (const server of servers) {
            server.close();
        }
    }
};

suite('The dev target', () => {
    const withDev = beforeEach(async () => {
        const port = await freePorts();
        // eslint-disable-next-line unicorn/no-missing-local-resource -- Compiled from `dev.ts`
        const script = fileURLToPath(new URL('../dev.js', import.meta.url));
        const child = spawn(process.execPath, [script, String(port)], {
            stdio: ['ignore', 'pipe', 'pipe'],
        });
        const exited = once(child, 'exit') as Promise<[number | null]>;
        let printed = '';
        for await (const chunk of child.stdout.setEncoding('utf8')) {
            printed += chunk as string;
            if (printed.includes('Ctrl-C')) {
                break;
            }
        }
        return { child, exited, port, printed };
    });
    withDev.afterEach(async ({ child, exited }) => {
        child.kill();
        await exited;
    });

    withDev.test(
        'Starts everything, says where it is, and stops when asked to',
        async ({ child, exited, port, printed }) => {
            const url = `http://127.0.0.1:${port + 1}/mcp`;
            const agent = await connectAgent(url);
            const added = await agent.authorized(async () =>
                agent.client.callTool({
                    name: 'add_note',
                    arguments: { title: 'Dolly', body: 'A sheep' },
                })
            );
            await agent.close();
            // As the command it prints for Claude Code signs in
            const tokens = await userTokens({
                issuer: `http://127.0.0.1:${port + 2}`,
                clientId: 'demo-agent',
                redirectUri: `http://localhost:${port + 3}/callback`,
                resource: url,
                scope: 'notes:read',
            });

            expect(printed)
                .to.include(`login --api http://127.0.0.1:${port}\n`)
                .and.to.include(`--callback-port ${port + 3} notes ${url}\n`);
            expect(added.isError).to.not.equal(true);
            expect(tokens.access_token).to.be.a('string');

            child.kill('SIGINT');
            expect(await exited).to.deep.equal([0, null]);
        }
    );
});
