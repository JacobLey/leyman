import type { Context } from 'mocha';
import { readFile } from 'node:fs/promises';
import { drizzle } from 'drizzle-orm/node-postgres';
import { Pool } from 'pg';
import { createDrizzleDocuments, createPgDocuments } from '@leyman/demo-lamassu-documents';
import { before } from 'mocha-chain';
import { PgDolly } from 'pg-dolly';
import { seedSql } from '#test/helpers/seed.js';

const schema = await readFile(new URL('../../schema.sql', import.meta.url), 'utf8');

/**
 * A database of its own for each test of the suite it's called in, holding `schema.sql` and the seed, with a small
 * pool, and both data modules on it. A failed test's database is kept.
 *
 * @returns Fixture, with `pool`, `db` (Drizzle on the pool) and `modules`, the two data modules by name
 */
// eslint-disable-next-line @typescript-eslint/explicit-module-boundary-types -- mocha-chain's fixture type is inferred
export const withDatabase = () => {
    const withDolly = before(async () => ({ dolly: await PgDolly.connect() }));
    withDolly.after(async ({ dolly }) => {
        await dolly.close();
    });
    // Built by the first suite to ask for it, and found on the server by every other
    const withTemplate = withDolly.before(async ({ dolly }) => ({
        template: await dolly.template(`${schema}\n${seedSql}`),
    }));
    const withClone = withTemplate.beforeEach(async ({ template }) => {
        const database = await template.clone();
        // Keep pools small: every test shares the server's `max_connections`
        const pool = new Pool({ connectionString: database.url, max: 3 });
        const db = drizzle({ client: pool });
        return {
            database,
            pool,
            db,
            modules: { pg: createPgDocuments(pool), drizzle: createDrizzleDocuments(db) },
        };
    });
    withClone.afterEach(async function (this: Context, { database, pool }) {
        await pool.end();
        if (this.currentTest?.state === 'failed') {
            database.keep();
        }
    });
    return withClone;
};
