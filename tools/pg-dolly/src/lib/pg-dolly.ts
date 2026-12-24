import type { QueryResult, QueryResultRow } from 'pg';
import { createHash, randomUUID } from 'node:crypto';
import { Client, DatabaseError } from 'pg';
import {
    PgDollyClosedError,
    PgDollyConnectionError,
    PgDollyDroppedError,
    PgDollyMissingUrlError,
    PgDollyPrefixError,
    PgDollyRetainMsError,
    PgDollyTemplateOwnerError,
} from './errors.js';

export interface PgDollyOptions {
    /**
     * Server to connect to, as a `postgres://` URL. Databases are created on it, and the URLs returned for them
     * differ from it only in the database name.
     *
     * @default process.env.DATABASE_URL
     */
    readonly url?: string | undefined;
    /**
     * Start of every database name `pg-dolly` creates. 1-20 lowercase letters, digits and underscores, starting with
     * a letter.
     *
     * @default 'pg_dolly'
     */
    readonly prefix?: string | undefined;
    /**
     * Settings of every database, as `ALTER DATABASE ... SET` would: e.g. `{ search_path: ['app', 'public'] }`. A
     * list is a setting that takes several values. Merged over the defaults, which pin the settings `initdb` takes from
     * the machine's locale and time zone, so they don't change what queries return. Names are case-insensitive, as in
     * Postgres: `timezone` overrides the default `TimeZone`.
     *
     * The collation, which `ORDER BY` on text follows, is no setting: databases get the server's.
     *
     * Templates are built with them (so a seed's timestamps don't depend on the server), and they are part of the
     * template's hash.
     *
     * @default defaultSettings
     */
    readonly settings?: Readonly<Record<string, DatabaseSetting>> | undefined;
    /**
     * How long, in milliseconds, a template no run has used is kept, and so is a database kept from a failed test.
     * A finite number of at least 0: `0` drops them on the next run.
     *
     * @default 86_400_000 (a day)
     */
    readonly retainMs?: number | undefined;
}

/**
 * A setting's value, or a list for a setting that takes several (e.g. `search_path`).
 */
export type DatabaseSetting = string | readonly string[];

/**
 * Settings every database gets, unless overridden: the ones `initdb` writes to `postgresql.conf` from the machine's
 * locale and time zone (other than `lc_messages`, which only a superuser can set). The collation is fixed as a database
 * is created, so it isn't among them.
 */
export const defaultSettings: Readonly<Record<string, DatabaseSetting>> = {
    TimeZone: 'UTC',
    DateStyle: 'ISO, MDY',
    lc_monetary: 'C',
    lc_numeric: 'C',
    lc_time: 'C',
    default_text_search_config: 'pg_catalog.simple',
};

export interface TemplateOptions {
    /**
     * SQL run after the schema, for data every test starts from (e.g. reference rows), so the schema can stay what
     * the migrations build. Part of the template's hash, like the schema: a changed seed builds a new template.
     *
     * It runs on a connection of its own, as a test's would, with the database's `settings` (e.g. its `search_path`),
     * whatever the schema set for its own session: a dump empties the `search_path`.
     */
    readonly seed?: string | undefined;
}

/**
 * A database to clone from, built from a schema's SQL.
 */
export interface DollyTemplate {
    /**
     * Database name, from the hash of the SQL.
     */
    readonly name: string;
    /**
     * Hash of the SQL the template was built from: the schema, and the seed if any.
     */
    readonly hash: string;
    /**
     * Creates a fresh database from the template, for one test.
     */
    readonly clone: () => Promise<DollyDatabase>;
}

/**
 * A database of its own, for one test.
 */
export interface DollyDatabase {
    /**
     * Name on the server, to look it up after `keep()`: the prefix, a random id for this run, and a count.
     */
    readonly name: string;
    /**
     * Connection URL: the server's URL, with this database's name.
     */
    readonly url: string;
    /**
     * Keeps the database when `close()` drops the rest, to inspect after a failed test, and prints its name. It is kept
     * even if the process is killed before `close()`. A later run drops it once `retainMs` has passed.
     *
     * @throws {PgDollyClosedError} Once `close()` is called, which drops the clone
     * @throws {PgDollyDroppedError} Once `drop()` is called
     */
    readonly keep: () => void;
    /**
     * Drops the database now, rather than when `close()` drops the rest, so its disk space is free for the next test.
     * Does nothing to one kept, so it can always follow a test. Any connection still open to it after 5 seconds is ended.
     *
     * Each drop makes the server write a checkpoint, which is slow unless its durability is turned off.
     */
    readonly drop: () => Promise<void>;
    /**
     * The same as `drop()`, for `await using`.
     */
    readonly [Symbol.asyncDispose]: () => Promise<void>;
}

/**
 * Written as the comment of every database `pg-dolly` creates. It only drops databases with its prefix _and_ this
 * marker, so it never touches a database it didn't make.
 */
type Marker =
    | {
          readonly pgDolly: 1;
          readonly prefix: string;
          /**
           * Being built, or a clone. Belongs to the run until it ends.
           */
          readonly kind: 'build' | 'clone';
          readonly run: string;
          /**
           * When a failed test's clone was kept.
           */
          readonly keptAt?: number;
      }
    | {
          readonly pgDolly: 1;
          readonly prefix: string;
          readonly kind: 'template';
          /**
           * When a run last used it.
           */
          readonly usedAt: number;
      };

interface DatabaseRow {
    readonly datname: string;
    readonly comment: string | null;
}

interface DatabaseState {
    readonly datistemplate: boolean;
    readonly datallowconn: boolean;
    readonly comment: string | null;
    /**
     * Whether this role may drop it, and use what is in it.
     */
    readonly owned: boolean;
}

/**
 * An advisory lock, as its purpose and what it locks.
 */
type Lock = readonly [purpose: string, name: string];

type SettingEntry = readonly [name: string, value: DatabaseSetting];

interface CloneState {
    readonly name: string;
    state: 'dropped' | 'kept' | 'open';
}

const prefixPattern = /^[a-z][\d_a-z]{0,19}$/v;
// A day
const defaultRetainMs = 86_400_000;

/**
 * SQLSTATE of dropping a database that still has connections.
 */
const objectInUse = '55006';
/**
 * Hex characters of the hash in a template's name: 128 bits.
 */
const hashLength = 32;
/**
 * Hex characters of a run's id: 48 bits, plenty for the runs alive at once.
 */
const runLength = 12;
/**
 * Changing how templates are built changes every hash, so no template built the old way is reused.
 */
const hashVersion = 'pg-dolly:1';

/**
 * Hash of a schema's SQL, its seed and the settings it is built with, which names their template.
 *
 * @param sql - Schema
 * @param seed - Seed, or `''` for none
 * @param settings - Database settings, sorted by name
 * @returns Hex hash
 */
const hashSql = (sql: string, seed: string, settings: readonly SettingEntry[]): string => {
    const hash = createHash('sha256').update(hashVersion).update('\0').update(sql);
    // SQL can't contain a NUL, so the separator can't be part of either
    if (seed) {
        hash.update('\0seed\0').update(seed);
    }
    hash.update('\0settings\0').update(JSON.stringify(settings));
    return hash.digest('hex').slice(0, hashLength);
};

/**
 * Merges the settings over the defaults. Postgres ignores the case of a setting's name, so names are lowercased:
 * `TIMEZONE` overrides the default `TimeZone`, rather than both being set in an order that decides which applies.
 *
 * @param settings - Settings given
 * @returns Every setting, sorted by name, so the same settings always hash the same
 */
const mergeSettings = (
    settings: Readonly<Record<string, DatabaseSetting>> = {}
): SettingEntry[] => {
    const merged = new Map<string, DatabaseSetting>();
    for (const [name, value] of [...Object.entries(defaultSettings), ...Object.entries(settings)]) {
        merged.set(name.toLowerCase(), value);
    }
    return [...merged].toSorted(([a], [b]) => (a < b ? -1 : 1));
};

/**
 * Reads the marker in a database's comment.
 *
 * @param comment - Database comment
 * @param prefix - Prefix the marker must have
 * @returns The marker in it, if it is one with that prefix
 */
const parseMarker = (comment: string | null, prefix: string): Marker | null => {
    if (comment === null) {
        return null;
    }
    try {
        const marker = JSON.parse(comment) as Partial<Marker> | null;
        return marker?.pgDolly === 1 && marker.prefix === prefix ? (marker as Marker) : null;
    } catch {
        return null;
    }
};

/**
 * Whether a database is left over, and the lock that shows nothing uses it.
 *
 * @param name - Database name
 * @param marker - Its marker
 * @param expired - Kept from before this time is too long
 * @returns The lock to drop it under, or `null` to keep it
 */
const leftoverLock = (name: string, marker: Marker, expired: number): Lock | null => {
    if (marker.kind === 'template') {
        // Every run using the template holds its use lock, shared
        return marker.usedAt <= expired ? ['use', name] : null;
    }
    if (marker.keptAt !== undefined && marker.keptAt > expired) {
        return null;
    }
    // The run's connection holds the lock until it ends, so getting it means the run is gone. Never this run's own
    // lock, which it would get again: sweeping happens before it makes anything.
    return ['run', marker.run];
};

/**
 * A fresh Postgres database per test, cloned from a template built once from the schema's SQL.
 *
 * Holds one admin connection to create and drop databases. Tests connect to their own databases themselves, with the
 * URLs it returns.
 */
export class PgDolly {
    readonly #client: Client;
    readonly #url: string;
    readonly #prefix: string;
    /**
     * Sorted by name, so the same settings always hash the same.
     */
    readonly #settings: readonly SettingEntry[];
    readonly #retainMs: number;
    /**
     * Identifies this run in the markers. The admin connection holds an advisory lock on it until the run ends, so
     * another run can tell whether its databases are still in use, or left behind by a crash.
     */
    readonly #run = randomUUID().replaceAll('-', '').slice(0, runLength);
    /**
     * Names `#nextName` gives, for the sweep.
     */
    readonly #unmarkedPattern: RegExp;
    readonly #templates = new Map<string, Promise<DollyTemplate>>();
    /**
     * Clones to drop, or mark as kept, at the end.
     */
    readonly #clones = new Set<CloneState>();
    /**
     * Templates are built one at a time. Two builds interleaving their queries on the one connection could each hold
     * one build lock while waiting on the other's, which another run might hold.
     */
    #building: Promise<unknown> = Promise.resolve();
    /**
     * The admin connection runs one query at a time. `pg` queues concurrent queries itself, but deprecates it.
     */
    #queue: Promise<void> = Promise.resolve();
    #count = 0;
    #closed: Promise<void> | null = null;

    private constructor(
        client: Client,
        url: string,
        options: {
            readonly prefix: string;
            readonly settings: readonly SettingEntry[];
            readonly retainMs: number;
        }
    ) {
        this.#client = client;
        this.#url = url;
        this.#prefix = options.prefix;
        // The prefix is only letters, digits and underscores
        this.#unmarkedPattern = new RegExp(
            String.raw`^${options.prefix}_(?<run>[\da-f]{${runLength}})_\d+$`,
            'u'
        );
        this.#settings = options.settings;
        this.#retainMs = options.retainMs;
    }

    /**
     * Connects to the server, and drops what earlier runs left behind: databases of runs that crashed, templates no
     * run has used for `retainMs`, and databases kept that long. Those of other roles are left to them.
     *
     * @param options - Which server, and how to name and set up databases on it
     * @returns A connected `PgDolly`
     * @rejects {PgDollyMissingUrlError} Without `url` or `DATABASE_URL`
     * @rejects {PgDollyConnectionError} When the server can't be reached, or refuses the connection
     * @rejects {PgDollyPrefixError} When the prefix can't start a database name
     * @rejects {PgDollyRetainMsError} When `retainMs` isn't a finite number of at least 0
     */
    public static async connect(options: PgDollyOptions = {}): Promise<PgDolly> {
        // eslint-disable-next-line n/no-process-env -- `DATABASE_URL` is the one input, by design
        const url = options.url ?? process.env.DATABASE_URL ?? '';
        if (url === '') {
            throw new PgDollyMissingUrlError();
        }
        const prefix = options.prefix ?? 'pg_dolly';
        if (!prefixPattern.test(prefix)) {
            throw new PgDollyPrefixError(prefix);
        }
        const retainMs = options.retainMs ?? defaultRetainMs;
        if (!Number.isFinite(retainMs) || retainMs < 0) {
            throw new PgDollyRetainMsError(retainMs);
        }

        const client = new Client({ connectionString: url });
        // Unhandled, a lost connection would crash the process. The next query rejects instead.
        client.on('error', () => {});
        try {
            await client.connect();
        } catch (error) {
            throw new PgDollyConnectionError(
                `${client.host}:${client.port}`,
                options.url === undefined ? 'DATABASE_URL' : 'the `url` option',
                error
            );
        }
        const dolly = new PgDolly(client, url, {
            prefix,
            retainMs,
            settings: mergeSettings(options.settings),
        });
        try {
            await dolly.#lock('run', dolly.#run);
            await dolly.#sweep();
        } catch (error) {
            // Left open, the connection would keep the process running
            await client.end();
            throw error;
        }
        return dolly;
    }

    /**
     * Gets the template for a schema, building it unless an earlier run already did. Templates are kept between
     * runs, named by the hash of the SQL, so only a changed schema is built again.
     *
     * @param sql - The schema, e.g. a committed `schema.sql`. An empty string gives an empty database.
     * @param options - Data to seed the template with
     * @returns The template, ready to clone
     * @rejects {PgDollyClosedError} Once `close()` is called
     * @rejects {PgDollyTemplateOwnerError} When another role built the template
     */
    public async template(sql: string, options: TemplateOptions = {}): Promise<DollyTemplate> {
        this.#assertOpen();
        const { seed = '' } = options;
        const hash = hashSql(sql, seed, this.#settings);
        let template = this.#templates.get(hash);
        if (!template) {
            template = this.#buildInTurn(sql, seed, hash);
            this.#building = template;
            this.#templates.set(hash, template);
        }
        return template;
    }

    /**
     * Drops this run's databases, except those kept, and closes the connection. Calling it again does nothing.
     * Connections to them get 5 seconds in all to close, then any still open are ended.
     *
     * @returns Once closed
     */
    public async close(): Promise<void> {
        this.#closed ??= this.#close();
        return this.#closed;
    }

    async #buildInTurn(sql: string, seed: string, hash: string): Promise<DollyTemplate> {
        try {
            await this.#building;
        } catch {
            // Another template's failure is reported to whoever asked for it
        }
        try {
            return await this.#template(sql, seed, hash);
        } catch (error) {
            // Built again on the next call
            this.#templates.delete(hash);
            throw error;
        }
    }

    async #close(): Promise<void> {
        try {
            // Dropped all at once at the end unless a test dropped its own, as each drop forces a checkpoint
            let hasWaited = false;
            for (const clone of this.#clones) {
                if (clone.state === 'kept') {
                    await this.#markKept(clone.name);
                } else if (hasWaited) {
                    // Connections to this one had the same wait to close
                    await this.#drop(clone.name, false);
                } else {
                    hasWaited = await this.#dropOnceUnused(clone.name);
                }
            }
        } finally {
            // Releases the advisory locks too. A clone left behind is dropped by a later run.
            await this.#client.end();
        }
    }

    async #template(sql: string, seed: string, hash: string): Promise<DollyTemplate> {
        const name = `${this.#prefix}_t_${hash}`;
        // Held until the run ends, so no other run drops the template as unused while this one clones it
        await this.#lockShared('use', name);
        // So two runs never build the same template at once: the second waits, then finds it built
        await this.#lock('build', name);
        try {
            const existing = await this.#database(name);
            if (existing?.owned === false) {
                throw new PgDollyTemplateOwnerError(name);
            }
            // Nothing can connect to a template and change it without first allowing connections again. One that
            // allows them may have been changed, so it is never reused.
            const isReusable = existing?.datistemplate === true && !existing.datallowconn;
            if (!isReusable) {
                if (existing) {
                    await this.#drop(name, existing.datistemplate);
                }
                await this.#build(name, sql, seed);
            }
            await this.#comment(name, {
                pgDolly: 1,
                prefix: this.#prefix,
                kind: 'template',
                usedAt: Date.now(),
            });
        } finally {
            await this.#unlock('build', name);
        }
        return { name, hash, clone: async () => this.#clone(name) };
    }

    /**
     * Builds under a temporary name, then renames it (which is atomic), so a template's real name never refers to
     * a half-built one.
     *
     * @param name - Template name
     * @param sql - Schema
     * @param seed - Data, run after the schema
     * @rejects {unknown} if building fails, after dropping the half-built database
     */
    async #build(name: string, sql: string, seed: string): Promise<void> {
        const building = this.#nextName();
        // From `template0`, so nothing added to `template1` on this server ends up in the template
        await this.#query(`CREATE DATABASE ${this.#identifier(building)} TEMPLATE template0`);
        let isTemplate = false;
        try {
            await this.#setUp(building, {
                pgDolly: 1,
                prefix: this.#prefix,
                kind: 'build',
                run: this.#run,
            });
            await this.#execute(building, sql);
            if (seed) {
                // On a connection of its own: the schema can change the session's settings, as a dump's
                // `set_config('search_path', '', false)` does, and the seed runs as a test's connection would see
                // the database, with its `settings`
                await this.#execute(building, seed);
            }
            await this.#query(
                `ALTER DATABASE ${this.#identifier(building)} WITH IS_TEMPLATE true ALLOW_CONNECTIONS false`
            );
            isTemplate = true;
            await this.#query(
                `ALTER DATABASE ${this.#identifier(building)} RENAME TO ${this.#identifier(name)}`
            );
        } catch (error) {
            await this.#drop(building, isTemplate);
            throw error;
        }
    }

    /**
     * Runs SQL on a new connection to a database.
     *
     * @param name - Database name
     * @param sql - Statements to run
     */
    async #execute(name: string, sql: string): Promise<void> {
        const client = new Client({ connectionString: this.#urlOf(name) });
        await client.connect();
        try {
            await client.query(sql);
        } finally {
            await client.end();
        }
    }

    async #clone(template: string): Promise<DollyDatabase> {
        this.#assertOpen();
        const name = this.#nextName();
        await this.#query(
            `CREATE DATABASE ${this.#identifier(name)} TEMPLATE ${this.#identifier(template)}`
        );
        const clone: CloneState = { name, state: 'open' };
        this.#clones.add(clone);
        // A clone doesn't inherit the template's settings
        await this.#setUp(name, {
            pgDolly: 1,
            prefix: this.#prefix,
            kind: 'clone',
            run: this.#run,
        });
        const drop = async (): Promise<void> => this.#dropClone(clone);
        return {
            name,
            drop,
            url: this.#urlOf(name),
            keep: () => {
                this.#keepClone(clone);
            },
            [Symbol.asyncDispose]: drop,
        };
    }

    #keepClone(clone: CloneState): void {
        const { name, state } = clone;
        // Closing drops the clone, so it can no longer be kept
        this.#assertOpen();
        if (state === 'dropped') {
            throw new PgDollyDroppedError(name);
        }
        if (state === 'kept') {
            return;
        }
        clone.state = 'kept';
        // Marked now, as the process may be killed before it closes. Closing marks it again, and reports a failure
        void Promise.allSettled([this.#markKept(name)]);
        process.stderr.write(`pg-dolly: kept database "${name}" for inspection\n`);
    }

    async #dropClone(clone: CloneState): Promise<void> {
        if (this.#closed) {
            // Drops it too
            await this.#closed;
            return;
        }
        if (clone.state === 'kept') {
            return;
        }
        clone.state = 'dropped';
        await this.#dropOnceUnused(clone.name);
        this.#clones.delete(clone);
    }

    async #markKept(name: string): Promise<void> {
        await this.#comment(name, {
            pgDolly: 1,
            prefix: this.#prefix,
            kind: 'clone',
            run: this.#run,
            keptAt: Date.now(),
        });
    }

    /**
     * Drops what earlier runs left behind. Only ever databases with this prefix and a marker, or with no comment and
     * a name only `pg-dolly` gives, and only this role's, as Postgres lets no one else drop them.
     *
     * Runs connecting at once sweep the same databases, so each drop happens under the lock that shows the
     * database is unused, and only if it is still as listed.
     */
    async #sweep(): Promise<void> {
        const { rows } = await this.#query<DatabaseRow>(
            `SELECT datname, shobj_description(oid, 'pg_database') AS comment
            FROM pg_database WHERE starts_with(datname, $1) AND pg_has_role(datdba, 'USAGE')`,
            [`${this.#prefix}_`]
        );
        const expired = Date.now() - this.#retainMs;
        for (const { datname, comment } of rows) {
            const marker = parseMarker(comment, this.#prefix);
            const lock = marker
                ? leftoverLock(datname, marker, expired)
                : this.#unmarkedLock(datname, comment);
            if (!lock || !(await this.#tryLock(...lock))) {
                continue;
            }
            try {
                // Another run may have dropped (or rebuilt) it between the listing and the lock
                const current = await this.#database(datname);
                if (current?.comment === comment) {
                    await this.#drop(datname, current.datistemplate);
                }
            } finally {
                await this.#unlock(...lock);
            }
        }
    }

    /**
     * A database is created before it can be marked, so a run that crashed in between leaves one without a marker.
     * Its name still says which run made it.
     *
     * @param name - Database name
     * @param comment - Its comment, which must be empty
     * @returns The lock of the run that made it, or `null` if `pg-dolly` didn't name it
     */
    #unmarkedLock(name: string, comment: string | null): Lock | null {
        const run = comment === null ? this.#unmarkedPattern.exec(name)?.groups?.run : undefined;
        return run === undefined ? null : ['run', run];
    }

    async #database(name: string): Promise<DatabaseState | null> {
        const { rows } = await this.#query<DatabaseState>(
            `SELECT datistemplate, datallowconn, shobj_description(oid, 'pg_database') AS comment,
                pg_has_role(datdba, 'USAGE') AS owned
            FROM pg_database WHERE datname = $1`,
            [name]
        );
        return rows[0] ?? null;
    }

    /**
     * Drops a clone, giving connections that are closing the time to. `pool.end()` resolves before its connections have
     * closed, and `FORCE` would end those with an error, which the pool emits.
     *
     * @see https://github.com/brianc/node-postgres/issues/2328
     *
     * @param name - Database name. `IF EXISTS`, as a test may have dropped it.
     * @returns Whether connections were still open after the wait, and so were ended
     * @rejects {DatabaseError} When Postgres refuses the drop for any other reason
     */
    async #dropOnceUnused(name: string): Promise<boolean> {
        try {
            // Without `FORCE`, Postgres waits 5 seconds for connections to close, then refuses:
            // https://github.com/postgres/postgres/blob/REL_18_0/src/backend/storage/ipc/procarray.c#L3750-L3814
            await this.#query(`DROP DATABASE IF EXISTS ${this.#identifier(name)}`);
            return false;
        } catch (error) {
            if (!(error instanceof DatabaseError && error.code === objectInUse)) {
                throw error;
            }
        }
        await this.#drop(name, false);
        return true;
    }

    /**
     * Drops a database. `FORCE` ends any connections left open, e.g. by a crashed test.
     *
     * @param name - Database name
     * @param isTemplate - Whether it is a template, which can't be dropped until it stops being one. One left invalid by
     * an interrupted drop, which Postgres refuses to alter, never is: a template stops being one before it is dropped,
     * and Postgres refuses to start dropping one that hasn't.
     */
    async #drop(name: string, isTemplate: boolean): Promise<void> {
        if (isTemplate) {
            await this.#query(`ALTER DATABASE ${this.#identifier(name)} WITH IS_TEMPLATE false`);
        }
        await this.#query(`DROP DATABASE IF EXISTS ${this.#identifier(name)} WITH (FORCE)`);
    }

    /**
     * Marks a new database, and applies the settings, in one round trip.
     *
     * @param name - Database name
     * @param marker - Its marker
     */
    async #setUp(name: string, marker: Marker): Promise<void> {
        const database = this.#identifier(name);
        const settings = this.#settings.map(
            ([setting, value]) =>
                `ALTER DATABASE ${database} SET ${this.#identifier(setting)} TO ${this.#settingValue(value)}`
        );
        await this.#query([this.#commentSql(name, marker), ...settings].join(';\n'));
    }

    #settingValue(value: DatabaseSetting): string {
        if (typeof value === 'string') {
            return this.#client.escapeLiteral(value);
        }
        return value.length === 0
            ? "''"
            : value.map(item => this.#client.escapeLiteral(item)).join(', ');
    }

    async #comment(name: string, marker: Marker): Promise<void> {
        await this.#query(this.#commentSql(name, marker));
    }

    #commentSql(name: string, marker: Marker): string {
        return `COMMENT ON DATABASE ${this.#identifier(name)} IS ${this.#client.escapeLiteral(JSON.stringify(marker))}`;
    }

    async #lock(purpose: string, name: string): Promise<void> {
        await this.#advisory('pg_advisory_lock', purpose, name);
    }

    async #lockShared(purpose: string, name: string): Promise<void> {
        await this.#advisory('pg_advisory_lock_shared', purpose, name);
    }

    async #tryLock(purpose: string, name: string): Promise<boolean> {
        return (await this.#advisory('pg_try_advisory_lock', purpose, name)) === true;
    }

    async #unlock(purpose: string, name: string): Promise<void> {
        await this.#advisory('pg_advisory_unlock', purpose, name);
    }

    /**
     * Advisory locks are keyed by a hash of their purpose and name.
     *
     * @param fn - Advisory lock function
     * @param purpose - What the lock is for
     * @param name - What it locks
     * @returns What the function returned
     */
    async #advisory(fn: string, purpose: string, name: string): Promise<unknown> {
        const { rows } = await this.#query<{ result: unknown }>(
            `SELECT ${fn}(hashtextextended($1, 0)) AS result`,
            [`pg-dolly:${purpose}:${name}`]
        );
        return rows[0]?.result;
    }

    /**
     * Runs a query on the admin connection once every query before it has finished.
     *
     * @param text - SQL
     * @param values - Its parameters
     * @returns The result
     */
    async #query<Row extends QueryResultRow = QueryResultRow>(
        text: string,
        values?: readonly unknown[]
    ): Promise<QueryResult<Row>> {
        const previous = this.#queue;
        const { promise, resolve } = Promise.withResolvers<void>();
        this.#queue = promise;
        try {
            await previous;
            return await this.#client.query<Row>(text, values as unknown[]);
        } finally {
            // Whether it succeeded or failed, the next query runs
            resolve();
        }
    }

    #nextName(): string {
        this.#count++;
        return `${this.#prefix}_${this.#run}_${this.#count}`;
    }

    #identifier(name: string): string {
        return this.#client.escapeIdentifier(name);
    }

    #urlOf(name: string): string {
        const url = new URL(this.#url);
        url.pathname = `/${encodeURIComponent(name)}`;
        return url.href;
    }

    #assertOpen(): void {
        if (this.#closed) {
            throw new PgDollyClosedError();
        }
    }
}
