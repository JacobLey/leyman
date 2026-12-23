// Runs the whole demo to try it out (`nx run @leyman/demo-agents-mcp:dev`): the notes API as its own process, the MCP
// server, and the dev authorization server, on a database that goes away when it stops. Takes the first of three ports
// in a row, 3000 unless given.
/* eslint-disable no-console -- What to try, for whoever runs it */
import type { Server } from 'node:http';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { serve } from '@hono/node-server';
import { createNotesMcpApp } from '@leyman/demo-agents-mcp';
import { listenDevAuthorizationServer } from 'oauth-dev-server';
import { PgDolly } from 'pg-dolly';
import { agentClientId } from '#test/helpers/agent.js';

const hostname = '127.0.0.1';
const firstPort = Number(process.argv[2] ?? 3000);
const [apiPort, mcpPort, authorizationPort, callbackPort] = [0, 1, 2, 3].map(
    offset => firstPort + offset
) as [number, number, number, number];
const apiUrl = `http://${hostname}:${apiPort}`;
const mcpUrl = `http://${hostname}:${mcpPort}/mcp`;
const scopes = ['notes:read', 'notes:write'];
const service = { clientId: 'notes-mcp', clientSecret: 'notes-mcp-secret', scopes };

const dolly = await PgDolly.connect();
const template = await dolly.template(
    await readFile(new URL(import.meta.resolve('@leyman/demo-openapi-database/schema.sql')), 'utf8')
);
const database = await template.clone();

const authorization = await listenDevAuthorizationServer({
    hostname,
    port: authorizationPort,
    resources: [
        { url: apiUrl, scopes },
        { url: mcpUrl, scopes },
    ],
    clients: [
        {
            clientId: 'notes-cli',
            redirectUris: [`http://${hostname}/callback`],
            deviceAuthorization: true,
        },
        // An agent's host, which may come back to either name of this machine
        {
            clientId: agentClientId,
            redirectUris: [
                `http://${hostname}/callback`,
                `http://localhost:${callbackPort}/callback`,
            ],
        },
    ],
    // The MCP server may exchange agents' tokens, issued for it, for the API's
    services: [{ ...service, tokenExchange: { subjectAudience: mcpUrl } }],
    accountId: 'dev-user',
});

const api = spawn(
    process.execPath,
    [fileURLToPath(import.meta.resolve('@leyman/demo-openapi-server/main'))],
    {
        env: {
            // eslint-disable-next-line n/no-process-env -- Node's own (where coverage goes, say)
            ...process.env,
            DATABASE_URL: database.url,
            NOTES_JWT_ISSUER: authorization.issuer,
            NOTES_RESOURCE: apiUrl,
            HOST: hostname,
            PORT: String(apiPort),
        },
        stdio: ['ignore', 'pipe', 'inherit'],
    }
);
const apiExited = once(api, 'exit');
// It prints a line once it listens
await Promise.race([once(api.stdout, 'data'), apiExited]);

const mcp = serve({
    hostname,
    fetch: createNotesMcpApp({
        resourceUrl: mcpUrl,
        issuer: authorization.issuer,
        allowedHosts: [hostname],
        api: {
            baseUrl: apiUrl,
            issuer: authorization.issuer,
            resource: apiUrl,
            clientId: service.clientId,
            clientSecret: service.clientSecret,
        },
        onError: error => {
            console.error(error);
        },
    }).fetch,
    port: mcpPort,
}) as Server;
await once(mcp, 'listening');

const cli = fileURLToPath(new URL('../../cli/bin.mjs', import.meta.url));
console.log(`
The notes API            ${apiUrl}
The MCP server           ${mcpUrl}
The authorization server ${authorization.issuer} (every login is dev-user's)

As a person, or an agent with a shell:

  ${cli} login --api ${apiUrl}
  ${cli} add --title "Dolly" --body "A sheep"
  ${cli} list

As an agent that connects to services, here Claude Code (then /mcp, to log in):

  claude mcp add --transport http --client-id ${agentClientId} --callback-port ${callbackPort} notes ${mcpUrl}

Ctrl-C stops everything, and drops the database.
`);

// Or the API stopping by itself, without which there is nothing to try
const { promise: stopped, resolve: stop } = Promise.withResolvers<void>();
process.once('SIGINT', stop).once('SIGTERM', stop);
await Promise.race([stopped, apiExited]);
api.kill();
await apiExited;
mcp.close();
// Rather than wait for connections kept open for a next request
mcp.closeAllConnections();
await authorization.close();
// Drops the database
await dolly.close();
