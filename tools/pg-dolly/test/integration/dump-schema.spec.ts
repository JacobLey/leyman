import { chmod, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import Path from 'node:path';
import { inspect } from 'node:util';
import { expect } from '@leyman/expect';
import { before, beforeEach, suite, test } from 'mocha-chain';
import { dumpSchema, PgDolly, PgDollyDumpError } from 'pg-dolly';
import { connect, Server, uniquePrefix } from '#test/helpers/server.js';

/**
 * Objects an ORM wouldn't see: a function, a trigger and a view, besides a table with a default and an index.
 */
const migration = `
CREATE TABLE item (id integer PRIMARY KEY, name text NOT NULL, created_at timestamptz NOT NULL DEFAULT now());
CREATE INDEX item_name ON item (name);
CREATE FUNCTION upper_name() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    NEW.name := upper(NEW.name);
    RETURN NEW;
END;
$$;
CREATE TRIGGER upper_name BEFORE INSERT ON item FOR EACH ROW EXECUTE FUNCTION upper_name();
CREATE VIEW item_names AS SELECT name FROM item;
CREATE SCHEMA tool;
CREATE TABLE tool.migrations (id serial PRIMARY KEY, name text NOT NULL);
INSERT INTO tool.migrations (name) VALUES ('001-item'), ('002-names');
`;

/**
 * Run a query and return its rows.
 *
 * @param url - Database
 * @param sql - Query
 * @returns Its rows
 */
const rows = async (url: string, sql: string): Promise<unknown[]> => {
    const client = await connect(url);
    try {
        const result = await client.query<Record<string, unknown>>(sql);
        return result.rows;
    } finally {
        await client.end();
    }
};

/**
 * Runs the migration, as a project's migrations would.
 *
 * @param url - Database
 */
const migrate = async (url: string): Promise<void> => {
    const client = await connect(url);
    try {
        await client.query(migration);
    } finally {
        await client.end();
    }
};

/**
 * Runs a function with environment variables set, as `pg_dump` sees them, then puts them back.
 *
 * @param variables - Values to set
 * @param fn - Function to run
 * @returns What the function returned
 */
const withEnvironment = async <T>(
    variables: Readonly<Record<string, string>>,
    fn: () => Promise<T>
): Promise<T> => {
    const { env } = process;
    const previous = Object.keys(variables).map(name => [name, env[name]] as const);
    Object.assign(env, variables);
    try {
        return await fn();
    } finally {
        for (const [name, value] of previous) {
            if (value === undefined) {
                Reflect.deleteProperty(env, name);
            } else {
                env[name] = value;
            }
        }
    }
};

suite('dumpSchema', () => {
    const withConnection = before(async () => {
        const prefix = uniquePrefix();
        return { prefix, dolly: await PgDolly.connect({ prefix }) };
    });
    // Chained from the connection alone, so it is closed even if the template can't be built
    withConnection.after(async ({ prefix, dolly }) => {
        await dolly.close();
        const server = await Server.connect();
        await server.dropAll(prefix);
        await server.close();
    });
    const withDolly = withConnection.before(async ({ dolly }) => ({
        empty: await dolly.template(''),
    }));

    /**
     * A database migrated from empty, as a project's migrations would build it.
     */
    const withMigrated = withDolly.beforeEach(async ({ empty }) => {
        const database = await empty.clone();
        await migrate(database.url);
        return { database };
    });

    withMigrated.test('Dumps what the migrations built', async ({ database }) => {
        const dump = await dumpSchema(database.url);

        expect(dump).to.include('CREATE TABLE public.item');
        expect(dump).to.include('CREATE INDEX item_name');
        expect(dump).to.include('CREATE FUNCTION public.upper_name()');
        expect(dump).to.include('CREATE TRIGGER upper_name');
        expect(dump).to.include('CREATE VIEW public.item_names');
    });

    withMigrated.test('Dumps the same schema to the same text', async ({ empty, database }) => {
        const other = await empty.clone();
        await migrate(other.url);

        expect(await dumpSchema(other.url)).to.equal(await dumpSchema(database.url));
    });

    withMigrated.test(
        'Leaves out the versions, and the psql-only restrict lines',
        async ({ database }) => {
            const dump = await dumpSchema(database.url);

            expect(dump).to.not.match(/Dumped (?:by|from)|\\(?:un)?restrict/v);
        }
    );

    withMigrated.test('Leaves out owners and privileges', async ({ database }) => {
        const dump = await dumpSchema(database.url);

        expect(dump).to.not.match(/GRANT|OWNER TO|REVOKE/v);
    });

    withMigrated.test('Ends with one newline', async ({ database }) => {
        const dump = await dumpSchema(database.url, { data: ['tool.migrations'] });

        expect(dump).to.match(/[^\n]\n$/v);
    });

    withMigrated.test('Builds a template that dumps the same', async ({ dolly, database }) => {
        const dump = await dumpSchema(database.url);
        const template = await dolly.template(dump);
        const clone = await template.clone();

        expect(await dumpSchema(clone.url)).to.equal(dump);
    });

    withDolly.test(
        'Keeps text as it is in functions, defaults, comments and rows',
        async ({ dolly, empty }) => {
            const database = await empty.clone();
            await rows(
                database.url,
                String.raw`
                CREATE TABLE note (id integer PRIMARY KEY, body text DEFAULT E'a\n\n\n\nb');
                COMMENT ON TABLE note IS E'one\n\n\ntwo';
                CREATE FUNCTION body() RETURNS text LANGUAGE sql AS E'SELECT \'x\n\n\n\\\\restrict y\'';
                INSERT INTO note VALUES
                    (1, E'p\n\n\nq'),
                    (2, E'\n\\restrict abc\n\\unrestrict abc\n-- Dumped by pg_dump version 1\n');`
            );
            const text = `SELECT public.body() AS function, obj_description('public.note'::regclass) AS comment,
                (SELECT pg_get_expr(adbin, adrelid) FROM pg_attrdef) AS default,
                (SELECT array_agg(body ORDER BY id) FROM public.note) AS rows`;

            const template = await dolly.template(
                await dumpSchema(database.url, { data: ['public.note'] })
            );
            const clone = await template.clone();

            expect(await rows(clone.url, text)).to.deep.equal(await rows(database.url, text));
        }
    );

    suite('With data', () => {
        withMigrated.test(
            "Dumps the rows of the tables given, such as a migration tool's",
            async ({ dolly, database }) => {
                const dump = await dumpSchema(database.url, { data: ['tool.migrations'] });
                const template = await dolly.template(dump);
                const clone = await template.clone();

                expect(
                    await rows(clone.url, 'SELECT id, name FROM tool.migrations ORDER BY id')
                ).to.deep.equal([
                    { id: 1, name: '001-item' },
                    { id: 2, name: '002-names' },
                ]);
            }
        );

        withMigrated.test('Sets the sequences the tables own', async ({ dolly, database }) => {
            const dump = await dumpSchema(database.url, { data: ['tool.migrations'] });
            const template = await dolly.template(dump);
            const clone = await template.clone();

            expect(
                await rows(
                    clone.url,
                    "INSERT INTO tool.migrations (name) VALUES ('003') RETURNING id"
                )
            ).to.deep.equal([{ id: 3 }]);
        });

        withMigrated.test('Leaves rows out by default', async ({ dolly, database }) => {
            const template = await dolly.template(await dumpSchema(database.url));
            const clone = await template.clone();

            expect(await rows(clone.url, 'SELECT * FROM tool.migrations')).to.deep.equal([]);
        });

        withMigrated.test('Dumps the same rows to the same text', async ({ empty, database }) => {
            const other = await empty.clone();
            await migrate(other.url);

            expect(await dumpSchema(other.url, { data: ['tool.migrations'] })).to.equal(
                await dumpSchema(database.url, { data: ['tool.migrations'] })
            );
        });
    });

    suite('Failures', () => {
        withMigrated.test(
            "Rejects with pg_dump's error when a data table doesn't exist",
            async ({ database }) => {
                const error: unknown = await expect(
                    dumpSchema(database.url, { data: ['public.missing'] })
                ).to.be.rejectedWith(PgDollyDumpError);

                expect(error).to.include({ name: 'PgDollyDumpError', exitCode: 1 });
                expect(error)
                    .to.have.property('message')
                    .that.matches(/^pg_dump failed \(exit code 1\): /v)
                    .and.includes('no matching tables were found')
                    .and.does.not.match(/\s$/v);
            }
        );

        test('Rejects what is not a URL, without repeating it', async () => {
            const error: unknown = await expect(
                dumpSchema('host=postgres password=secret_word')
            ).to.be.rejectedWith(PgDollyDumpError);

            expect(error).to.include({
                exitCode: null,
                message: 'pg_dump failed: the database must be a postgres:// URL',
            });
            expect(inspect(error)).to.not.include('secret_word');
        });

        for (const [where, url] of [
            ['in the URL', 'postgres://user:secret_word%zz@127.0.0.1:1/db'],
            [
                'as a parameter',
                'postgres://user@127.0.0.1:1/db?sslmode=disable&password=secret_word%zz',
            ],
        ] as const) {
            test(`Rejects a password ${where} that isn't percent-encoding, without repeating it`, async () => {
                const error: unknown = await expect(dumpSchema(url)).to.be.rejectedWith(
                    PgDollyDumpError,
                    "the database URL's password is not valid percent-encoding"
                );

                expect(error).to.include({ exitCode: null }).and.not.have.property('cause');
                expect(inspect(error)).to.not.include('secret_word');
            });
        }

        withMigrated.test('Rejects when pg_dump is not on the PATH', async ({ database }) => {
            const error = await withEnvironment(
                { PATH: '' },
                async (): Promise<unknown> =>
                    expect(dumpSchema(database.url)).to.be.rejectedWith(PgDollyDumpError, 'ENOENT')
            );

            expect(error).to.include({ exitCode: null });
        });
    });

    suite('Passwords', () => {
        /**
         * A role whose password appears nowhere else, with a database of its own to dump.
         */
        const withServer = withDolly.before(async () => ({ server: await Server.connect() }));
        const withRoleDolly = withServer
            .before(async ({ prefix, server }) => {
                const role = `${prefix}_dumper`;
                const password = `${prefix}_secret`;
                return { role, password, url: await server.createRole(role, password) };
            })
            .before(async ({ prefix, url }) => ({
                roleDolly: await PgDolly.connect({ prefix: `${prefix}_r`, url }),
            }));
        const withRole = withRoleDolly.before(async ({ roleDolly }) => {
            const template = await roleDolly.template(migration);
            return { roleDatabase: await template.clone() };
        });
        withRoleDolly.after(async ({ roleDolly }) => {
            await roleDolly.close();
        });
        withServer.after(async ({ server, prefix }) => {
            await server.dropAll(`${prefix}_r`);
            await server.dropRole(`${prefix}_dumper`);
            await server.close();
        });

        withRole.test(
            'Leaves the password out of the error when pg_dump fails',
            async ({ password, roleDatabase }) => {
                const error: unknown = await expect(
                    dumpSchema(roleDatabase.url, { data: ['public.missing'] })
                ).to.be.rejectedWith(PgDollyDumpError, 'no matching tables were found');

                expect(inspect(error)).to.not.include(password);
            }
        );

        withRole.test(
            'Takes the password from a password parameter',
            async ({ password, roleDatabase }) => {
                const url = new URL(roleDatabase.url);
                url.password = 'wrong';
                // The last one counts, as in libpq
                url.search = `sslmode=disable&password=wrong&password=${password}`;

                expect(await dumpSchema(url.href)).to.equal(await dumpSchema(roleDatabase.url));
            }
        );

        withRole.test(
            'Leaves a password parameter out of the error when pg_dump fails',
            async ({ password, roleDatabase }) => {
                const url = new URL(roleDatabase.url);
                url.password = '';
                url.search = `password=${password}`;

                const error: unknown = await expect(
                    dumpSchema(url.href, { data: ['public.missing'] })
                ).to.be.rejectedWith(PgDollyDumpError, 'no matching tables were found');

                expect(inspect(error)).to.not.include(password);
            }
        );

        withRole.test(
            "Uses the environment's PGPASSWORD when the URL has none",
            async ({ password, roleDatabase }) => {
                const url = new URL(roleDatabase.url);
                url.password = '';

                const dump = await withEnvironment({ PGPASSWORD: password }, async () =>
                    dumpSchema(url.href)
                );

                expect(dump).to.equal(await dumpSchema(roleDatabase.url));
            }
        );
    });

    suite('With a stand-in pg_dump', () => {
        /**
         * A `pg_dump` first on the PATH that records how it was run, and prints what it is given.
         */
        const withStandIn = beforeEach(async () => {
            const directory = await mkdtemp(Path.join(tmpdir(), 'pg-dolly-pg-dump-'));
            const pgDump = Path.join(directory, 'pg_dump');
            await writeFile(
                pgDump,
                [
                    '#!/usr/bin/env node',
                    "const { appendFileSync } = require('node:fs');",
                    'const { env } = process;',
                    'const run = { args: process.argv.slice(2), password: env.PGPASSWORD };',
                    "appendFileSync(env.STAND_IN_RUNS, JSON.stringify(run) + '\\n');",
                    "process.stdout.write(env.STAND_IN_STDOUT ?? '');",
                    "process.stderr.write(env.STAND_IN_STDERR ?? '');",
                    "process.exitCode = Number(env.STAND_IN_EXIT ?? '0');",
                    '',
                ].join('\n')
            );
            await chmod(pgDump, 0o755);
            const runs = Path.join(directory, 'runs.jsonl');
            const withStandInEnvironment = async <T>(
                variables: Readonly<Record<string, string>>,
                fn: () => Promise<T>
            ): Promise<T> =>
                withEnvironment(
                    {
                        // eslint-disable-next-line n/no-process-env -- Keeps node on the PATH
                        PATH: `${directory}${Path.delimiter}${process.env.PATH ?? ''}`,
                        STAND_IN_RUNS: runs,
                        ...variables,
                    },
                    fn
                );
            const readRuns = async (): Promise<{ args: string[]; password?: string }[]> => {
                const text = await readFile(runs, 'utf8');
                return text
                    .trim()
                    .split('\n')
                    .map(line => JSON.parse(line) as { args: string[]; password?: string });
            };
            return { directory, withStandInEnvironment, readRuns };
        });
        withStandIn.afterEach(async ({ directory }) => {
            await rm(directory, { recursive: true, force: true });
        });

        withStandIn.test(
            'Passes the password in PGPASSWORD, and the other parameters in the URL',
            async ({ withStandInEnvironment, readRuns }) => {
                await withStandInEnvironment({}, async () =>
                    dumpSchema(
                        // eslint-disable-next-line sonarjs/no-hardcoded-passwords -- No server checks them
                        'postgres://user:first_word@host:1/db?password=second_word&&sslmode=disable&application_name=x'
                    )
                );

                expect(await readRuns()).to.deep.equal([
                    {
                        args: [
                            '--schema-only',
                            '--no-owner',
                            '--no-privileges',
                            '--no-tablespaces',
                            '--dbname=postgres://user@host:1/db?sslmode=disable&application_name=x',
                        ],
                        // eslint-disable-next-line sonarjs/no-hardcoded-passwords -- No server checks it
                        password: 'second_word',
                    },
                ]);
            }
        );

        withStandIn.test(
            'Drops the lines that vary from the header and the end, and nothing between',
            async ({ withStandInEnvironment }) => {
                const dump = await withStandInEnvironment(
                    {
                        STAND_IN_STDOUT: [
                            '--',
                            '-- PostgreSQL database dump',
                            '--',
                            '',
                            String.raw`\restrict key`,
                            '',
                            '-- Dumped from database version 17.0',
                            '-- Dumped by pg_dump version 17.0',
                            '',
                            'SET a = 1;',
                            '',
                            '',
                            "SELECT '",
                            '-- Dumped by pg_dump version 17.0',
                            String.raw`\unrestrict key`,
                            "';",
                            '',
                            String.raw`\unrestrict key`,
                            '',
                        ].join('\n'),
                    },
                    async () => dumpSchema('postgres://user@host:1/db')
                );

                expect(dump).to.equal(
                    [
                        '--',
                        '-- PostgreSQL database dump',
                        '--',
                        '',
                        'SET a = 1;',
                        '',
                        '',
                        "SELECT '",
                        '-- Dumped by pg_dump version 17.0',
                        String.raw`\unrestrict key`,
                        "';",
                        '',
                    ].join('\n')
                );
            }
        );

        withStandIn.test(
            'Gives what pg_dump printed when it fails, without the newline',
            async ({ withStandInEnvironment }) => {
                const error = await withStandInEnvironment(
                    { STAND_IN_EXIT: '2', STAND_IN_STDERR: 'pg_dump: error: boom\n' },
                    async (): Promise<unknown> =>
                        expect(dumpSchema('postgres://user@host:1/db')).to.be.rejectedWith(
                            PgDollyDumpError
                        )
                );

                expect(error).to.include({
                    exitCode: 2,
                    message: 'pg_dump failed (exit code 2): pg_dump: error: boom',
                });
            }
        );
    });
});
