import type { Context } from 'mocha';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { drizzle } from 'drizzle-orm/node-postgres';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import { getTableConfig } from 'drizzle-orm/pg-core';
import { Pool } from 'pg';
import { notes } from '@leyman/demo-openapi-database';
import { expect } from '@leyman/expect';
import { createTableSql, PostgresStore } from 'idempotency-keys/postgres';
import { before, suite } from 'mocha-chain';
import { PgDolly } from 'pg-dolly';

const schema = await readFile(
    new URL(import.meta.resolve('@leyman/demo-openapi-database/schema.sql')),
    'utf8'
);
const migrationsFolder = fileURLToPath(new URL('../../migrations', import.meta.url));

suite('Database', () => {
    const withDolly = before(async () => {
        const dolly = await PgDolly.connect();
        return { dolly, template: await dolly.template(schema) };
    });
    withDolly.after(async ({ dolly }) => {
        await dolly.close();
    });

    const withDb = withDolly.beforeEach(async ({ template }) => {
        const database = await template.clone();
        const pool = new Pool({ connectionString: database.url, max: 2 });
        return { database, pool, db: drizzle({ client: pool }) };
    });
    withDb.afterEach(async function (this: Context, { database, pool }) {
        await pool.end();
        if (this.currentTest?.state === 'failed') {
            database.keep();
        }
    });

    withDb.test('Makes the id and the time', async ({ db }) => {
        const [note] = await db
            .insert(notes)
            .values({ owner: 'dev-user', title: 'a', body: 'b' })
            .returning();

        // A version 7 UUID
        expect(note?.id).to.match(
            /^[\da-f]{8}-[\da-f]{4}-7[\da-f]{3}-[89ab][\da-f]{3}-[\da-f]{12}$/v
        );
        expect(note?.createdAt).to.be.an.instanceOf(Date);
    });

    withDb.test('Keeps a time to the millisecond, as the API returns it', async ({ db, pool }) => {
        await db.insert(notes).values({ owner: 'dev-user', title: 'a', body: 'b' });

        const { rows } = await pool.query(
            "SELECT created_at = date_trunc('milliseconds', created_at) AS exact FROM notes"
        );

        expect(rows).to.deep.equal([{ exact: true }]);
    });

    withDb.test('Orders ids made in one transaction', async ({ db }) => {
        const made = await db
            .insert(notes)
            .values(
                Array.from({ length: 20 }, (_, i) => ({
                    owner: 'dev-user',
                    title: String(i),
                    body: '',
                }))
            )
            .returning();

        const ids = made.map(({ id }) => id);
        expect(ids).to.deep.equal(ids.toSorted((a, b) => a.localeCompare(b)));
    });

    withDb.test('Has the indexes the schema declares', async ({ pool }) => {
        const { rows } = await pool.query<{ indexname: string }>(
            "SELECT indexname FROM pg_indexes WHERE tablename = 'notes' AND indexname <> 'notes_pkey'"
        );

        expect(rows.map(({ indexname }) => indexname)).to.deep.equal(
            getTableConfig(notes).indexes.map(({ config }) => config.name)
        );
    });

    withDb.test("Reads any page of an owner's notes from the index, in order", async ({ pool }) => {
        const client = await pool.connect();
        try {
            // Costs a sort out of any plan that can do without one, whatever the size of the table
            await client.query('SET enable_sort = off');

            // As both servers read a page after the first
            const { rows } = await client.query<Readonly<Record<string, string>>>(
                "EXPLAIN SELECT * FROM notes WHERE owner = 'dev-user' AND (created_at, id) < ('2026-01-01', '019b0000-0000-7000-8000-000000000000') ORDER BY created_at DESC, id DESC LIMIT 20"
            );

            const plan = rows.map(row => row['QUERY PLAN']).join('\n');
            expect(plan).to.include('notes_owner_created_at_id');
            // Starts at the cursor, rather than read and drop what comes before it
            expect(plan).to.match(/Index Cond: .*ROW\(created_at, id\) < ROW\(/v);
            expect(plan).not.to.match(/Filter|Sort/v);
        } finally {
            client.release();
        }
    });

    withDb.test('Creates idempotency_keys as idempotency-keys declares it', async () => {
        // A custom migration, written as the library exports it (and its spec pins), so the two can't drift
        const migration = await readFile(
            new URL('../../migrations/0003_add-idempotency-keys.sql', import.meta.url),
            'utf8'
        );

        expect(migration).to.equal(createTableSql());
    });

    withDb.test('Has the table idempotency-keys stores in', async ({ pool }) => {
        await pool.query(
            "INSERT INTO idempotency_keys (identity, fingerprint, expires_at) VALUES ('\\x00', '\\x00', now())"
        );

        const store = new PostgresStore({ client: pool });

        expect(await store.deleteExpired()).to.equal(1);
    });

    withDb.test('Has every migration recorded, so migrating does nothing', async ({ db, pool }) => {
        const journal = JSON.parse(
            await readFile(new URL('../../migrations/meta/_journal.json', import.meta.url), 'utf8')
        ) as { readonly entries: readonly unknown[] };
        const recorded = async (): Promise<number> => {
            const { rows } = await pool.query<{ count: number }>(
                'SELECT count(*)::int AS count FROM drizzle.__drizzle_migrations'
            );
            return rows[0]!.count;
        };
        expect(await recorded()).to.equal(journal.entries.length);

        // Running a migration again would fail, as its tables already exist
        await migrate(db, { migrationsFolder });

        expect(await recorded()).to.equal(journal.entries.length);
    });
});
