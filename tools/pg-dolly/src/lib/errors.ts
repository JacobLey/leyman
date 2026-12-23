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
 * The server couldn't be reached, or refused the connection. The message says which server and why, and never the
 * password. `cause` is `pg`'s error.
 */
export class PgDollyConnectionError extends PgDollyError {
    /**
     * Host (or socket directory) and port connected to.
     */
    public readonly address: string;
    public constructor(address: string, source: string, cause: unknown) {
        // A host with several addresses fails with an error for each, and no message of its own
        const reasons = cause instanceof AggregateError ? (cause.errors as unknown[]) : [cause];
        const reason = reasons.map(error => (error as Error).message).join(', ');
        super(`Could not connect to the Postgres server of ${source}, at ${address}: ${reason}`, {
            cause,
        });
        this.name = 'PgDollyConnectionError';
        this.address = address;
    }
}

/**
 * The template for this SQL was built by another role. Its tables belong to that role, so this one couldn't use a clone.
 */
export class PgDollyTemplateOwnerError extends PgDollyError {
    /**
     * Name of the template.
     */
    public readonly template: string;
    public constructor(template: string) {
        super(
            `The template ${template} belongs to another role: use a \`prefix\` of its own for each role`
        );
        this.name = 'PgDollyTemplateOwnerError';
        this.template = template;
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
 * `keep()` was called on a database `drop()` already dropped.
 */
export class PgDollyDroppedError extends PgDollyError {
    /**
     * Name of the database.
     */
    public readonly database: string;
    public constructor(database: string) {
        super(`Database ${database} was dropped, so it can't be kept`);
        this.name = 'PgDollyDroppedError';
        this.database = database;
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
