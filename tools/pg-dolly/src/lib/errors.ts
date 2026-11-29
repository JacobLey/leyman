/**
 * Base of every error `pg-dolly` throws.
 */
export abstract class PgDollyError extends Error {}

/**
 * Neither the `url` option nor `DATABASE_URL` says which server to connect to.
 */
export class PgDollyMissingUrlError extends PgDollyError {
    public constructor() {
        super('No Postgres server to connect to: set DATABASE_URL, or pass the `url` option');
        this.name = 'PgDollyMissingUrlError';
    }
}

/**
 * The prefix can't safely start database names.
 */
export class PgDollyPrefixError extends PgDollyError {
    public readonly prefix: string;
    public constructor(prefix: string) {
        super(
            `Invalid prefix ${JSON.stringify(prefix)}: use 1-20 lowercase letters, digits and underscores, starting with a letter`
        );
        this.name = 'PgDollyPrefixError';
        this.prefix = prefix;
    }
}

/**
 * `retainMs` isn't a finite number of at least 0. Not a number would never drop anything, and a negative number would
 * drop kept clones while someone may be looking at them.
 */
export class PgDollyRetainMsError extends PgDollyError {
    public readonly retainMs: number;
    public constructor(retainMs: number) {
        super(`Invalid retainMs ${retainMs}: use a finite number of milliseconds of at least 0`);
        this.name = 'PgDollyRetainMsError';
        this.retainMs = retainMs;
    }
}

/**
 * `dumpSchema()` couldn't dump the database: its URL isn't a URL, `pg_dump` couldn't run (e.g. it isn't on the `PATH`),
 * or `pg_dump` failed (e.g. it couldn't connect, or a `data` table doesn't exist). The message has what `pg_dump`
 * printed, and never the password.
 */
export class PgDollyDumpError extends PgDollyError {
    /**
     * `pg_dump`'s exit code, or `null` when it didn't run, or was killed.
     */
    public readonly exitCode: number | null;
    public constructor(reason: string, exitCode: number | null = null) {
        const status = exitCode === null ? '' : ` (exit code ${exitCode})`;
        super(`pg_dump failed${status}: ${reason}`);
        this.name = 'PgDollyDumpError';
        this.exitCode = exitCode;
    }
}

/**
 * The `PgDolly` was used after `close()`.
 */
export class PgDollyClosedError extends PgDollyError {
    public constructor() {
        super('PgDolly is closed');
        this.name = 'PgDollyClosedError';
    }
}
