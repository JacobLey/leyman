<div style="text-align:center">

# pg-dolly-schema

Keep a schema.sql of what your Postgres migrations build, for any migration tool, and fail CI when the committed file is stale.

[![npm package](https://badge.fury.io/js/pg-dolly-schema.svg)](https://www.npmjs.com/package/pg-dolly-schema)
[![License](https://img.shields.io/npm/l/pg-dolly-schema.svg)](https://github.com/JacobLey/leyman/blob/main/apps/pg-dolly-schema/LICENSE)

</div>

One way to keep track of a Postgres schema is to commit a dump of it next to the migrations (the `structure.sql` approach). A PR's diff then shows the real schema change, and tests can build a database from one file. That only works while the file matches what the migrations actually build, and someone has to notice when it doesn't.

`pg-dolly-schema` runs your migrate command (`drizzle-kit migrate`, `prisma migrate deploy`, a Kysely script) with `DATABASE_URL` set to a fresh, empty database, dumps the result with `pg_dump --schema-only`, and writes it to `schema.sql`. In CI, run it without `--write`, and it fails if the file would change.

The file is what Postgres says the migrations built, rather than an ORM's model of the schema, so triggers, functions and views written by hand are all in it. Since every run applies the migrations from empty, a migration that can't run cleanly fails too. The same schema always dumps to the same text, with no versions or random keys in it, and the file is plain SQL that any client can run.

[`pg-dolly`](https://www.npmjs.com/package/pg-dolly) builds each test's database from `schema.sql`, and the dump is built as a pg-dolly template along the way, which proves it applies. For why the schema is SQL, see [pg-dolly's WHY-PG-DOLLY.md](https://github.com/JacobLey/leyman/blob/main/tools/pg-dolly/WHY-PG-DOLLY.md#why-the-schema-is-sql).

Guides and the full reference are on the [docs site](https://jacobley.github.io/leyman/packages/pg-dolly-schema/).

## Contents

- [Install](#install)
- [Example](#example)
- [Migrate commands](#migrate-commands)
- [In CI](#in-ci)
- [CLI](#cli)
- [API](#api)

## Install

```sh
npm i --save-dev pg-dolly-schema
```

ESM only, for Node.js 24 or later. Needs a Postgres server in `DATABASE_URL` (as a user that can create databases), and `pg_dump` on the `PATH`, at least the server's major version.

## Example

```sh
npx pg-dolly-schema --migrate 'drizzle-kit migrate' --write
```

This clones an empty database on the server, runs the migrate command with `DATABASE_URL` set to it, dumps its schema and writes it to `schema.sql`. Without `--write` it writes nothing, and fails if `schema.sql` would change.

The clones it made are dropped at the end, except the one a failed migrate command ran on, which is kept to inspect. The templates they came from stay, as pg-dolly keeps every template: an empty one, and one for each distinct dump, named `<prefix>_t_<hash>`. Tests with the same prefix and no seed clone the dump's template rather than build it again. The first pg-dolly run with the prefix a day after a template was last used drops it, and [pg-dolly's README](https://www.npmjs.com/package/pg-dolly#how-it-works) says how to drop them sooner.

## Migrate commands

The command runs in a shell, in `--cwd`, with `DATABASE_URL` pointing at the empty database. It must migrate that database. A command that leaves it empty (for example because the tool reads another variable) fails, so it can't quietly migrate some other database instead.

| Tool            | Command                                                                                           | Notes                                                                                                                                                                |
| --------------- | ------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Drizzle         | `drizzle-kit migrate`                                                                             | With `dbCredentials: { url: process.env.DATABASE_URL }` in `drizzle.config.ts`. Keep `drizzle-kit`'s own check (nothing left to `generate`) for what Drizzle models. |
| Prisma          | `prisma migrate deploy`                                                                           | With `url = env("DATABASE_URL")` in the datasource.                                                                                                                  |
| Kysely          | `node migrate.ts`                                                                                 | A script that runs `Migrator.migrateToLatest()` on a `PostgresDialect` connected to `process.env.DATABASE_URL`.                                                      |
| Plain SQL files | `for f in migrations/*.sql; do psql -v ON_ERROR_STOP=1 -f "$f" "$DATABASE_URL" \|\| exit 1; done` |                                                                                                                                                                      |

Every dump leaves out owners, privileges and tablespaces, which name one server's roles. Changing data in migrations works, but the snapshot only keeps the schema, and the rows of the `--data` tables.

Migration tools add a table of their own to record what ran (Drizzle's `drizzle.__drizzle_migrations`, Prisma's `_prisma_migrations`). A schema-only dump keeps that table but not its rows, so a database built from `schema.sql` looks like nothing was migrated, and migrating it (say, an app that migrates on startup, in a test) would run every migration again. `--data` keeps a table's rows too:

```sh
npx pg-dolly-schema --migrate 'drizzle-kit migrate' --data drizzle.__drizzle_migrations --write
```

Migrating a database built from that file then does nothing.

`--data` dumps the rows as they are, so they must come out the same on every run, or the check fails every time. Drizzle's table works: each row is a migration's hash and the time written in its journal. A table that records when each migration ran doesn't, such as one with `applied_at timestamptz DEFAULT now()`, Prisma's `_prisma_migrations` (a random `id`, and `started_at`) or Kysely's `kysely_migration` (`timestamp`). With plain SQL files, record each migration by its name alone:

```sql
-- migrations/001_init.sql
CREATE TABLE public.schema_migrations (name text PRIMARY KEY);
INSERT INTO public.schema_migrations VALUES ('001_init');

-- migrations/002_orders.sql
INSERT INTO public.schema_migrations VALUES ('002_orders');
```

With `--data public.schema_migrations`, the file then only changes when a migration does.

## In CI

Without `--write` nothing is written, and the command fails if `schema.sql` is missing or would change. Run it that way in CI, and it fails when someone changed the migrations without regenerating `schema.sql`, or edited it by hand:

```sh
npx pg-dolly-schema --migrate 'drizzle-kit migrate'
```

As an Nx target, set the command in `env` rather than as an option, because Nx passes options to the command in double quotes, where the shell expands `$DATABASE_URL` before the migrations see the database they should migrate.

```json
{
  "targets": {
    "schema-snapshot": {
      "executor": "nx:run-commands",
      "options": {
        "command": "pg-dolly-schema $(test -n \"$CI\" || echo --write)",
        "cwd": "{projectRoot}",
        "env": { "PG_DOLLY_SCHEMA_MIGRATE": "drizzle-kit migrate" }
      },
      "cache": true,
      "inputs": [
        "{projectRoot}/migrations/**/*",
        "{projectRoot}/schema.sql",
        { "runtime": "pg_dump --version" },
        { "runtime": "psql \"$DATABASE_URL\" -XtAc 'SHOW server_version'" },
        { "env": "CI" }
      ],
      "outputs": ["{projectRoot}/schema.sql"]
    }
  }
}
```

`$(test -n "$CI" || echo --write)` adds `--write` only when `CI` is empty, in a POSIX shell, so the target writes the file on your machine and checks it in CI. It works in an npm script too.

`schema.sql` depends on the versions of both `pg_dump` and the server (`pg_dump` writes for its own version, and dumps what the server reports), so both are inputs. A different version on another machine then shows up as a stale snapshot, rather than hiding behind the cache.

## CLI

```sh
pg-dolly-schema --migrate <command> [--file schema.sql] [--cwd .] [--write] [--data <table>...] [--prefix pg_dolly]
```

| Option            | Default                   | Description                                                                                                                                      |
| ----------------- | ------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------ |
| `--migrate`       | `PG_DOLLY_SCHEMA_MIGRATE` | Required. Shell command that migrates the database in `DATABASE_URL` from empty.                                                                 |
| `--file`          | `schema.sql`              | File to write the schema to, relative to `--cwd`.                                                                                                |
| `--cwd`           | `.`                       | Directory the command runs in, and `--file` is relative to.                                                                                      |
| `--write`         | `false`                   | Write the file. Without it, nothing is written, and the command fails if the file is not up to date.                                             |
| `--check`, `--ci` | `true` without `--write`  | Fail if the file is not up to date, rather than writing it. `--no-check` and `--no-ci` are the same as `--write`. Fails together with `--write`. |
| `--data`          | —                         | Table to keep the rows of too, e.g. the migration tool's own. Repeat for several. See [Migrate commands](#migrate-commands).                     |
| `--prefix`        | `pg_dolly`                | Prefix of the databases created, as in [`PgDolly.connect()`](https://www.npmjs.com/package/pg-dolly#options).                                    |

Every option can also be set as an environment variable: `PG_DOLLY_SCHEMA_` and the option in capitals (`PG_DOLLY_SCHEMA_MIGRATE`). The server is always `DATABASE_URL`, since the CLI has no `--url`.

On a failed migration, a failed `pg_dump`, a missing `DATABASE_URL` or a server it can't reach, an invalid `--prefix` or an outdated file (without `--write`), the CLI prints the error's message and exits with code 1. For an outdated file, it ends with how to write it. Other errors print their stack trace. No error has the password in `DATABASE_URL`: `pg_dump` gets it in `PGPASSWORD`, not on its command line.

## API

### `snapshotSchema(options)`

What the CLI runs. Only `check: false` writes the file, and `check` defaults to `true`. The other options are as above: `migrate` (required), `file`, `cwd`, `data`, `prefix`, and `url` (default `process.env.DATABASE_URL`).

**Returns** `Promise<void>`

**Rejects**

| Error                                                                                                   | When                                                                                                                                                                                                                                                                                                                  |
| ------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `PgDollySchemaMigrateError`                                                                             | The migrate command failed. Has `command`, `exitCode` (`null` if killed) and `database`, which is kept.                                                                                                                                                                                                               |
| `PgDollySchemaEmptyError`                                                                               | The migrate command succeeded but left the database empty. Has `command`.                                                                                                                                                                                                                                             |
| `PopulateFilesCheckError`, from [`populate-files`](https://www.npmjs.com/package/populate-files#errors) | With `check` (the default), the file is not up to date.                                                                                                                                                                                                                                                               |
| From [`pg-dolly`](https://www.npmjs.com/package/pg-dolly#errors)                                        | `PgDollyMissingUrlError` without `url` or `DATABASE_URL`, `PgDollyConnectionError` when the server can't be reached or refuses the connection, `PgDollyPrefixError` for an invalid prefix, and `PgDollyDumpError` when `pg_dump` fails (e.g. a `--data` table that doesn't exist, or `pg_dump` is not on the `PATH`). |

`PgDollySchemaMigrateError` and `PgDollySchemaEmptyError` extend `PgDollySchemaError`. `PopulateFilesCheckError` is exported too (populate-files' own class), so `instanceof` works without installing populate-files. So is the `SnapshotSchemaOptions` type.

To dump a database's schema yourself, use [`dumpSchema()`](https://www.npmjs.com/package/pg-dolly#dumpschemaurl-options) from `pg-dolly`.
