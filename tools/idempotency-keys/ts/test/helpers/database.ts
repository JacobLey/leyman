import type { Context } from 'mocha';
import { Client, Pool } from 'pg';
import { createTableSql } from 'idempotency-keys/postgres';
import { before } from 'mocha-chain';
import { PgDolly } from 'pg-dolly';

/**
 * A database of its own for each test of the suite it's called in, holding the default table, with a small pool
 * and a client to listen on. A failed test's database is kept.
 *
 * @returns Fixture, with `database`, `pool` and `listener`
 */
// eslint-disable-next-line @typescript-eslint/explicit-module-boundary-types -- mocha-chain's fixture type is inferred
export const withDatabase = () => {
    const withDolly = before(async () => ({ dolly: await PgDolly.connect() }));
    withDolly.after(async ({ dolly }) => {
        await dolly.close();
    });
    // Built by the first suite to ask for it, and found on the server by every other
    const withTemplate = withDolly.before(async ({ dolly }) => ({
        template: await dolly.template(createTableSql()),
    }));
    const withClone = withTemplate.beforeEach(async ({ template }) => {
        const database = await template.clone();
        const listener = new Client({ connectionString: database.url });
        await listener.connect();
        // Keep pools small: every test shares the server's `max_connections`
        return { database, listener, pool: new Pool({ connectionString: database.url, max: 3 }) };
    });
    withClone.afterEach(async function (this: Context, { database, pool, listener }) {
        await Promise.all([pool.end(), listener.end()]);
        if (this.currentTest?.state === 'failed') {
            database.keep();
        }
    });
    return withClone;
};
