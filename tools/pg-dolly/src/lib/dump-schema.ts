import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { PgDollyDumpError } from './errors.js';

const execFileAsync = promisify(execFile);

/**
 * 256 MiB. A large schema dumps to megabytes, beyond `execFile`'s 1 MiB default.
 */
const maxDumpBytes = 268_435_456;

/**
 * Lines of a dump's header, which is everything before its first statement: comments, blank lines and `\restrict`.
 */
const headerLine = /^(?:$|--|\\restrict )/v;

/**
 * Header lines that differ between dumps of the same schema: the server's and `pg_dump`'s versions, and `\restrict`,
 * which recent `pg_dump` writes with a random key (and `\unrestrict` as its last line). Those two are psql
 * meta-commands, so no other client could run the dump, and they only protect `psql` from a malicious one.
 */
const unstableHeaderLine = /^(?:-- Dumped (?:by pg_dump|from database) version |\\restrict )/v;

/**
 * Makes the same schema always give the same text: drops the lines that vary from the header and the end.
 *
 * Everything between is left byte for byte as `pg_dump` wrote it, which is the same every time. A function's body, a
 * default, a comment or a row may hold any text, blank lines and lines like those dropped here included.
 *
 * @param dump - Output of one run of `pg_dump`
 * @returns Normalized SQL, ending in one newline
 */
const normalizeDump = (dump: string): string => {
    const lines = dump.split('\n');
    const start = lines.findIndex(line => !headerLine.test(line));
    const end = lines.findLastIndex(
        line => line !== '' && !line.startsWith(String.raw`\unrestrict `)
    );
    // Dropping a line leaves the blank lines around it, which are dropped with it
    const header = lines
        .slice(0, start)
        .filter(line => !unstableHeaderLine.test(line))
        .map(line => `${line}\n`)
        .join('')
        .replaceAll(/\n{3,}/gv, '\n\n');
    return `${header}${lines.slice(start, end + 1).join('\n')}\n`;
};

export interface DumpSchemaOptions {
    /**
     * Tables to dump the rows of too, after the schema, e.g. a migration tool's own table, so a database built
     * from the dump knows its migrations ran. Each is a `pg_dump --table` pattern, e.g. `drizzle.__drizzle_migrations`.
     * Sequences the tables own are set to match.
     */
    readonly data?: readonly string[] | undefined;
}

/**
 * A database URL without its password, and the password.
 */
interface Connection {
    readonly url: string;
    readonly password: string | undefined;
}

/**
 * Decodes a percent-encoded password.
 *
 * @param encoded - As the URL holds it
 * @returns The decoded password
 * @throws {PgDollyDumpError} When it isn't valid percent-encoding, without saying what it is, or the `URIError` as its
 * cause, so the password reaches no message, cause or stack
 */
const decodePassword = (encoded: string): string => {
    try {
        return decodeURIComponent(encoded);
    } catch {
        throw new PgDollyDumpError(
            "the database URL's password is not valid percent-encoding: encode each % as %25"
        );
    }
};

/**
 * Splits the password out of a database URL, for `pg_dump` to read from `PGPASSWORD`. A command line is visible to
 * every user of the machine (`ps`), and is part of the error when the command fails, so it never holds the password.
 *
 * A `password` query parameter is the password too, and libpq takes the last one given, over the URL's own:
 * https://www.postgresql.org/docs/current/libpq-connect.html#LIBPQ-CONNSTRING-URIS. The query is split by hand, as
 * `URLSearchParams` writes the parameters it keeps back with `+` for a space, which libpq doesn't decode.
 *
 * @param url - As a `postgres://` URL
 * @returns The URL without a password, and the password if it had one
 * @throws {PgDollyDumpError} When it isn't a URL, or its password isn't valid percent-encoding, without saying what it
 * is, as it may hold a password
 */
const splitPassword = (url: string): Connection => {
    const parsed = URL.parse(url);
    if (!parsed) {
        throw new PgDollyDumpError('the database must be a postgres:// URL');
    }
    let password = parsed.password === '' ? undefined : decodePassword(parsed.password);
    parsed.password = '';
    const params: string[] = [];
    for (const param of parsed.search.slice(1).split('&')) {
        if (param.startsWith('password=')) {
            password = decodePassword(param.slice('password='.length));
        } else if (param !== '') {
            params.push(param);
        }
    }
    parsed.search = params.join('&');
    return { url: parsed.href, password };
};

/**
 * Runs `pg_dump`, leaving out what is specific to one server: owners, privileges and tablespaces.
 *
 * @param connection - The database, and its password
 * @param args - What to dump
 * @returns What pg_dump wrote
 * @rejects {PgDollyDumpError} When `pg_dump` can't run, or fails
 */
const pgDump = async (connection: Connection, args: readonly string[]): Promise<string> => {
    // The caller's environment, e.g. its own PGPASSWORD, reaches pg_dump
    const { env } = process;
    try {
        const { stdout } = await execFileAsync(
            'pg_dump',
            [
                ...args,
                '--no-owner',
                '--no-privileges',
                '--no-tablespaces',
                `--dbname=${connection.url}`,
            ],
            {
                encoding: 'utf8',
                maxBuffer: maxDumpBytes,
                env:
                    connection.password === undefined
                        ? env
                        : { ...env, PGPASSWORD: connection.password },
            }
        );
        return stdout;
    } catch (error) {
        // `execFile` gives what the command printed, as the `encoding` given
        const { code, message, stderr } = error as {
            readonly code?: unknown;
            readonly message: string;
            readonly stderr: string;
        };
        // A number is pg_dump's exit code, and what it printed says why. Anything else says why it couldn't run.
        throw typeof code === 'number'
            ? new PgDollyDumpError(stderr.trim(), code)
            : new PgDollyDumpError(message);
    }
};

/**
 * Dumps a database's schema with `pg_dump`, without the lines that differ between two dumps of the same schema (its
 * version comments and psql's `\restrict`), so the same schema always gives the same text, and any client (including
 * `template()`) can run it. Needs `pg_dump` on the `PATH`, at least the server's major version.
 *
 * Owners, privileges and tablespaces are left out: they name roles and tablespaces of one server, which another may
 * not have.
 *
 * The password is passed to `pg_dump` in `PGPASSWORD`, never on its command line, so no other user of the machine
 * sees it, and no error shows it.
 *
 * @param url - Database to dump, as a `postgres://` URL
 * @param options - Tables whose rows to dump too
 * @returns The schema as SQL
 * @rejects {PgDollyDumpError} When `url` isn't a URL, its password isn't valid percent-encoding, or `pg_dump` fails: it is not on the `PATH`, can't connect, or
 * a `data` table doesn't exist
 */
export const dumpSchema = async (url: string, options: DumpSchemaOptions = {}): Promise<string> => {
    const { data = [] } = options;
    const connection = splitPassword(url);
    const dumps = await Promise.all([
        pgDump(connection, ['--schema-only']),
        ...(data.length > 0
            ? [
                  // As `INSERT`s, which any client can run, rather than `COPY … FROM stdin`, which only psql can
                  pgDump(connection, [
                      '--data-only',
                      '--column-inserts',
                      ...data.map(table => `--table=${table}`),
                  ]),
              ]
            : []),
    ]);
    return dumps.map(dump => normalizeDump(dump)).join('\n');
};
