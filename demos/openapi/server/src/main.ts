/* eslint-disable no-console -- A server's own log */
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { once } from 'node:events';
import { serve } from '@hono/node-server';
import { DrizzleQueryError } from 'drizzle-orm/errors';
import { drizzle } from 'drizzle-orm/node-postgres';
import { Pool } from 'pg';
import { createNotesApp, jwtAuthenticator } from './server.js';

const idleCheckMs = 100;

/**
 * An environment variable the server can't run without.
 *
 * @param name - Its name
 * @returns Its value
 * @throws {Error} When it isn't set
 */
const required = (name: string): string => {
    // eslint-disable-next-line n/no-process-env -- Where a server's configuration comes from
    const value = process.env[name];
    if (value === undefined) {
        throw new Error(`Set ${name}`);
    }
    return value;
};

/**
 * Logs an error, without the users' text that Drizzle puts in a failed query's message (its parameters).
 *
 * @param error - Any a request ended in, or the pool's
 */
const report = (error: Error): void => {
    console.error(
        error instanceof DrizzleQueryError
            ? [`Failed query: ${error.query}`, error.cause?.stack].join('\n')
            : error.stack
    );
};

// eslint-disable-next-line n/no-process-env -- Where a server's configuration comes from
const { HOST = '127.0.0.1', PORT = '3000', NOTES_SHUTDOWN_TIMEOUT_MS = '25000' } = process.env;

const issuer = required('NOTES_JWT_ISSUER');
// The API's own URL, which is also the audience its tokens are issued for
const resource = required('NOTES_RESOURCE');

const pool = new Pool({ connectionString: required('DATABASE_URL') });
// A connection lost while idle (Postgres restarted, say) is an `error` event, and one nobody listens for ends the
// process. The pool has dropped the connection by then, and opens another when it needs one.
pool.on('error', report);

const app = createNotesApp({
    db: drizzle({ client: pool }),
    authenticate: jwtAuthenticator({ issuer, audience: resource }),
    protectedResource: { resource, authorizationServers: [issuer] },
    onError: report,
});

// `serve` makes a `node:http` server, unless told otherwise
const server = serve({ fetch: app.fetch, hostname: HOST, port: Number(PORT) }) as Server;
await once(server, 'listening');
console.log(`Listening on http://${HOST}:${(server.address() as AddressInfo).port}`);

// Asked to stop: takes no more connections, finishes the requests it has, and only then lets go of the database
const { promise: stopped, resolve: stop } = Promise.withResolvers<void>();
process.once('SIGTERM', stop).once('SIGINT', stop);
await stopped;
const deadline = setTimeout(() => {
    console.error(`Requests were still running after ${NOTES_SHUTDOWN_TIMEOUT_MS} ms`);
    // Not only their connections: a query that is stuck would keep the pool, and so the process, open for ever
    // eslint-disable-next-line unicorn/no-process-exit -- The whole process is what has to end
    process.exit(1);
}, Number(NOTES_SHUTDOWN_TIMEOUT_MS));
// A connection is kept open after its request, for the client's next: closed as soon as it's idle, not seconds later
const idle = setInterval(() => {
    server.closeIdleConnections();
}, idleCheckMs);
server.close();
await once(server, 'close');
clearInterval(idle);
await pool.end();
clearTimeout(deadline);
