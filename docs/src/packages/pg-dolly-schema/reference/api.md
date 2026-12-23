---
description: The pg-dolly-schema CLI and its options, snapshotSchema, and its errors.
---

# API and CLI

## CLI

```sh
pg-dolly-schema --migrate <command> [--file schema.sql] [--cwd .] [--write] [--data <table>...] [--prefix pg_dolly]
```

| Option            | Default                   | Description                                                                                                                                                                                                   |
| ----------------- | ------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `--migrate`       | `PG_DOLLY_SCHEMA_MIGRATE` | Required. Shell command that migrates the database in `DATABASE_URL` from empty.                                                                                                                              |
| `--file`          | `schema.sql`              | File to write the schema to, relative to `--cwd`.                                                                                                                                                             |
| `--cwd`           | `.`                       | Directory the command runs in, and `--file` is relative to.                                                                                                                                                   |
| `--write`         | `false`                   | Write the file. Without it, nothing is written, and the command fails if the file is not up to date.                                                                                                          |
| `--check`, `--ci` | `true` without `--write`  | Fail if the file is not up to date, rather than writing it. `--no-check` and `--no-ci` are the same as `--write`. Fails together with `--write`.                                                              |
| `--data`          | —                         | Table to keep the rows of too, e.g. the migration tool's own. Repeat for several. Its rows must be the same on every run: see [Migrate commands](/packages/pg-dolly-schema/getting-started#migrate-commands). |
| `--prefix`        | `pg_dolly`                | Prefix of the databases created, as in [`PgDolly.connect()`](/packages/pg-dolly/reference/api#options).                                                                                                       |

Every option can also be set as an environment variable: `PG_DOLLY_SCHEMA_` and the option in capitals (`PG_DOLLY_SCHEMA_MIGRATE`). The server is always `DATABASE_URL`.

On a failed migration, a failed `pg_dump`, a missing `DATABASE_URL` or a server it can't reach, an invalid `--prefix` or an outdated file (without `--write`), the CLI prints the error's message and exits with code 1. For an outdated file, it ends with how to write it. Other errors print their stack trace. No error has the password in `DATABASE_URL`: `pg_dump` gets it in `PGPASSWORD`, not on its command line.

## `snapshotSchema(options)`

What the CLI runs.

```ts
import { snapshotSchema } from 'pg-dolly-schema';

await snapshotSchema({ migrate: 'drizzle-kit migrate', cwd: 'packages/app', check: false });
```

| Option    | Type       | Default                    | Description                                                                                         |
| --------- | ---------- | -------------------------- | --------------------------------------------------------------------------------------------------- |
| `migrate` | `string`   | —                          | Shell command that migrates the database in `DATABASE_URL` from empty.                              |
| `file`    | `string`   | `'schema.sql'`             | Where the schema is written, relative to `cwd`.                                                     |
| `cwd`     | `string`   | `process.cwd()`            | Directory the command runs in, and `file` is relative to.                                           |
| `check`   | `boolean`  | `true`                     | Fail if the file isn't up to date, rather than writing it. Only `false` writes it.                  |
| `url`     | `string`   | `process.env.DATABASE_URL` | Server to migrate a database on, as a `postgres://` URL.                                            |
| `data`    | `string[]` | `[]`                       | Tables to keep the rows of too, as `pg_dump --table` patterns, e.g. `drizzle.__drizzle_migrations`. |
| `prefix`  | `string`   | `'pg_dolly'`               | Prefix of the databases created.                                                                    |

**Returns** `Promise<void>`.

**Throws**

| Error                                                                                           | When                                                                                                                                                    |
| ----------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `PgDollySchemaMigrateError`                                                                     | The migrate command failed. Has `command`, `exitCode` (`null` if killed) and `database`, which is kept.                                                 |
| `PgDollySchemaEmptyError`                                                                       | The migrate command succeeded but left the database empty. Has `command`.                                                                               |
| `PopulateFilesCheckError`, from [populate-files](/packages/populate-files/reference/api#errors) | With `check` (the default), the file is not up to date.                                                                                                 |
| From [pg-dolly](/packages/pg-dolly/reference/api#errors)                                        | No `DATABASE_URL`, a server that can't be reached, an invalid prefix, or `pg_dump` failed (`PgDollyDumpError`, e.g. a `data` table that doesn't exist). |

`PgDollySchemaMigrateError` and `PgDollySchemaEmptyError` extend `PgDollySchemaError`.

```ts
import { PgDollySchemaMigrateError, snapshotSchema } from 'pg-dolly-schema';

try {
    await snapshotSchema({ migrate: 'drizzle-kit migrate', check: false });
} catch (error) {
    if (error instanceof PgDollySchemaMigrateError) {
        console.error(`Migrations failed: inspect ${error.database}`);
    }
}
```

`PopulateFilesCheckError` is exported too (populate-files' own class), so `instanceof` works without installing populate-files. So is the `SnapshotSchemaOptions` type.
