import { randomBytes } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { Client, Pool } from 'pg';

/**
 * The role every library other than lamassu connects as: it may read and update the tables, and has no `BYPASSRLS`
 * (nor is it a superuser or a table's owner), so Postgres applies row-level security to it. That is RLS's fair setup:
 * a table's owner, which apps often connect as, skips its policies.
 */
export const appRole = 'lamassu_comparison_app';
// eslint-disable-next-line sonarjs/no-hardcoded-passwords -- The role outlives each run on the local test server, so every run must log in with the same password
const appPassword = 'lamassu-comparison';

/**
 * Random bytes in a database's name, so runs never share one.
 */
const nameSuffixBytes = 4;
/**
 * Connections of each database's pool.
 */
const poolSize = 4;

/**
 * A database of the comparison's own, on the server `DATABASE_URL` points at, dropped once done.
 */
export interface Database {
    readonly name: string;
    /**
     * As the server's admin, who owns every table: how lamassu's data module connects.
     */
    readonly url: string;
    /**
     * As {@link appRole}.
     */
    readonly appUrl: string;
    /**
     * A small pool on `url`.
     */
    readonly pool: Pool;
    /**
     * Runs statements as the admin, one connection at a time.
     */
    readonly admin: (sql: string) => Promise<void>;
    readonly drop: () => Promise<void>;
}

/**
 * The server to create databases on.
 *
 * @returns `DATABASE_URL`
 * @throws {Error} When it isn't set
 */
export const serverUrl = (): string => {
    // eslint-disable-next-line n/no-process-env -- The server the devcontainer and CI run, as every Postgres test reads it
    const url = process.env.DATABASE_URL;
    if (url === undefined) {
        throw new Error(
            'Set DATABASE_URL to a Postgres server the comparison may create databases on'
        );
    }
    return url;
};

const withDatabase = (url: string, database: string, user?: string): string => {
    const parsed = new URL(url);
    parsed.pathname = `/${database}`;
    if (user !== undefined) {
        parsed.username = user;
        parsed.password = appPassword;
    }
    return parsed.href;
};

/**
 * Runs SQL on one connection, then closes it.
 *
 * @param url - where
 * @param sql - one or more statements
 */
const run = async (url: string, sql: string): Promise<void> => {
    const client = new Client({ connectionString: url });
    await client.connect();
    try {
        await client.query(sql);
    } finally {
        await client.end();
    }
};

/**
 * Creates {@link appRole}, unless it exists. A role belongs to the server rather than a database, so it outlives the
 * databases; it owns nothing.
 *
 * @param url - the server
 */
const ensureAppRole = async (url: string): Promise<void> => {
    // A run creating it at the same moment makes one of these fail on the role, or on the catalog's unique index
    await run(
        url,
        `DO $$ BEGIN
            CREATE ROLE ${appRole} LOGIN PASSWORD '${appPassword}' NOSUPERUSER NOBYPASSRLS;
        EXCEPTION WHEN duplicate_object OR unique_violation THEN NULL;
        END $$`
    );
};

/**
 * Reads one of the demo's SQL files, which it exports for this.
 *
 * @param name - the file, as the demo's package exports it
 * @returns the file's statements
 */
export const demoSql = async (name: 'bench-seed.sql' | 'schema.sql'): Promise<string> =>
    readFile(new URL(import.meta.resolve(`@leyman/demo-lamassu-documents/${name}`)), 'utf8');

/**
 * Creates a database, runs the SQL in it on one connection (so `setseed` holds for every `random()` after it), and
 * grants {@link appRole} reads and updates of every table.
 *
 * @param label - part of its name, which also has a random suffix so runs never share one
 * @param sql - the statements, in order
 * @returns its name, URLs and pool, and how to drop it
 */
export const createDatabase = async (label: string, sql: readonly string[]): Promise<Database> => {
    const server = serverUrl();
    await ensureAppRole(server);
    const name = `lamassu_comparison_${label}_${randomBytes(nameSuffixBytes).toHex()}`;
    await run(server, `CREATE DATABASE ${name}`);
    const url = withDatabase(server, name);
    const client = new Client({ connectionString: url });
    await client.connect();
    try {
        for (const statements of sql) {
            await client.query(statements);
        }
        await client.query(`GRANT SELECT, UPDATE ON ALL TABLES IN SCHEMA public TO ${appRole}`);
    } finally {
        await client.end();
    }
    const pool = new Pool({ connectionString: url, max: poolSize });
    return {
        name,
        url,
        pool,
        appUrl: withDatabase(server, name, appRole),
        admin: async statements => run(url, statements),
        drop: async () => {
            await pool.end();
            // Without `FORCE`, Postgres waits for the pool's connections, which are still closing:
            // https://github.com/brianc/node-postgres/issues/2328
            await run(server, `DROP DATABASE IF EXISTS ${name}`);
        },
    };
};
