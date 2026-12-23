import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { Pool } from 'pg';
import { NotesClient } from '@leyman/demo-openapi-client';
import { expect } from '@leyman/expect';
import { suite, test } from 'mocha-chain';
import { listenDevAuthorizationServer, userTokens } from 'oauth-dev-server';
import { withDatabase } from '#test/helpers/database.js';

const resource = 'https://notes.test';
const main = fileURLToPath(import.meta.resolve('@leyman/demo-openapi-server/main'));

/**
 * Starts the server as its own process, as a deployment would.
 *
 * @param env - Its whole configuration
 * @returns The process, what it printed to stderr, and how it exits
 */
const start = (env: Readonly<Record<string, string>>) => {
    const child = spawn(process.execPath, [main], {
        // eslint-disable-next-line n/no-process-env -- Node's own (where coverage goes, say), none of the server's
        env: { ...process.env, DATABASE_URL: undefined, ...env },
        stdio: ['ignore', 'pipe', 'pipe'],
    });
    const printed = { stderr: '' };
    child.stderr.setEncoding('utf8').on('data', (chunk: string) => {
        printed.stderr += chunk;
    });
    return { child, printed, exited: once(child, 'close') as Promise<[number | null]> };
};

suite('main', () => {
    test('Says what is missing from its configuration', async () => {
        const { exited, printed } = start({});

        expect(await exited).to.deep.equal([1, null]);
        expect(printed.stderr).to.include('Set NOTES_JWT_ISSUER');
    });

    const withMain = withDatabase().beforeEach(async ({ database }) => {
        const authorization = await listenDevAuthorizationServer({
            resources: [{ url: resource, scopes: ['notes:read', 'notes:write'] }],
            clients: [{ clientId: 'app', redirectUris: ['http://127.0.0.1/callback'] }],
            services: [],
            accountId: 'dev-user',
        });
        const server = start({
            DATABASE_URL: database.url,
            NOTES_JWT_ISSUER: authorization.issuer,
            NOTES_RESOURCE: resource,
            PORT: '0',
            NOTES_SHUTDOWN_TIMEOUT_MS: '1000',
        });
        // The test's own connection, which can lock, drop and terminate what the server uses
        const pool = new Pool({ connectionString: database.url, max: 2 });
        const [line] = (await once(createInterface({ input: server.child.stdout }), 'line')) as [
            string,
        ];
        const tokens = await userTokens({
            resource,
            issuer: authorization.issuer,
            clientId: 'app',
            redirectUri: 'http://127.0.0.1:1/callback',
            scope: 'notes:read notes:write',
        });
        const client = new NotesClient({
            baseUrl: line.replace('Listening on ', ''),
            token: tokens.access_token,
        });
        return { ...server, authorization, client, pool };
    });
    withMain.afterEach(async ({ authorization, child, exited, pool }) => {
        child.kill();
        await exited;
        await authorization.close();
        await pool.end();
    });

    /**
     * Waits until the server has a query in the database that a condition holds for.
     *
     * @param pool - The test's connection
     * @param condition - On `pg_stat_activity`
     */
    const untilQuery = async (pool: Pool, condition: string): Promise<void> => {
        let rowCount: number | null;
        do {
            ({ rowCount } = await pool.query(
                `SELECT 1 FROM pg_stat_activity WHERE datname = current_database() AND pid <> pg_backend_pid() AND ${condition}`
            ));
        } while (rowCount === 0);
    };

    withMain.test(
        'Goes on serving when Postgres drops its connections',
        async ({ client, pool, printed }) => {
            await client.call('listNotes', {});
            await untilQuery(pool, "state = 'idle' AND query LIKE '%from \"notes\"%'");

            await pool.query(
                'SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = current_database() AND pid <> pg_backend_pid() AND query LIKE \'%from "notes"%\''
            );
            while (!printed.stderr.includes('terminating connection')) {
                await new Promise(resolve => {
                    setImmediate(resolve);
                });
            }

            const listed = await client.call('listNotes', {});
            expect(listed.status).to.equal(200);
        }
    );

    withMain.test(
        'Finishes the request it has when told to stop',
        async ({ client, pool, child, exited, printed }) => {
            const locking = await pool.connect();
            try {
                await locking.query('BEGIN; LOCK TABLE notes');
                const created = client.call('createNote', { body: { title: 'Dolly', body: '' } });
                await untilQuery(pool, "wait_event_type = 'Lock'");

                child.kill('SIGTERM');
                await locking.query('COMMIT');

                const { status } = await created;
                expect(status).to.equal(201);
                expect(await exited).to.deep.equal([0, null]);
                expect(printed.stderr).to.equal('');
            } finally {
                locking.release();
            }
        }
    );

    withMain.test(
        "Drops the requests that don't finish in time when told to stop",
        async ({ client, pool, child, exited, printed }) => {
            const locking = await pool.connect();
            try {
                await locking.query('BEGIN; LOCK TABLE notes');
                const dropped = expect(
                    client.call('createNote', { body: { title: 'Dolly', body: '' } })
                ).to.be.rejectedWith(TypeError);
                await untilQuery(pool, "wait_event_type = 'Lock'");

                child.kill('SIGTERM');

                await dropped;
                expect(await exited).to.deep.equal([1, null]);
                expect(printed.stderr).to.equal('Requests were still running after 1000 ms\n');
            } finally {
                locking.release(true);
            }
        }
    );

    withMain.test(
        "Logs a query that fails, without users' text",
        async ({ client, pool, printed }) => {
            await pool.query('ALTER TABLE notes RENAME TO moved');

            const failed: unknown = await expect(
                client.call('createNote', { body: { title: 'Dolly', body: 'A sheep' } })
            ).to.be.rejected;

            expect(failed).to.include({ status: 500 });
            expect(printed.stderr).to.match(
                /Failed query: insert into "notes"[\s\S]+does not exist/v
            );
            expect(printed.stderr).to.not.include('sheep');
        }
    );
});
