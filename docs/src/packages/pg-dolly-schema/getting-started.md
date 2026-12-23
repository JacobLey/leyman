---
description: Install pg-dolly-schema, give it your migrate command, and check schema.sql in CI, including as an Nx target.
---

# Getting started

## Install

::: code-group

```sh [npm]
npm i --save-dev pg-dolly-schema
```

```sh [pnpm]
pnpm add --save-dev pg-dolly-schema
```

```sh [yarn]
yarn add --dev pg-dolly-schema
```

:::

::: tip
pg-dolly-schema is ESM only, for Node.js 24 or later. It needs a Postgres server in `DATABASE_URL` (as a user that can create databases), and `pg_dump` on the `PATH`, at least the server's major version.
:::

## Write `schema.sql`

Run it with the command that migrates your database:

```sh
npx pg-dolly-schema --migrate 'drizzle-kit migrate' --write
```

1. It clones an empty database on the server, with [pg-dolly](/packages/pg-dolly/).
2. It runs the migrate command in a shell, with `DATABASE_URL` set to that database.
3. It dumps the schema with [`dumpSchema`](/packages/pg-dolly/guides/schema#dumpschema), and builds the dump as a template, which proves it applies.
4. It writes `schema.sql`. Without `--write`, it only [checks](#check-it-in-ci) that the file is up to date.

The clones it made are dropped at the end, except the one a failed migrate command ran on, which is kept to inspect. The templates they came from stay, as pg-dolly keeps every template: an empty one, and one for each distinct dump, named `<prefix>_t_<hash>`. Tests with the same prefix and no seed clone the dump's template rather than build it again. The first pg-dolly run with the prefix a day after a template was last used drops it, and [Cleanup](/packages/pg-dolly/guides/how-it-works#cleanup) says how to drop them sooner.

## Migrate commands

The command runs in a shell, in `--cwd`, with `DATABASE_URL` pointing at the empty database. It must migrate that database. A command that leaves it empty (for example because the tool reads another variable) fails, so it can't quietly migrate some other database instead.

| Tool            | Command                                                                                           | Notes                                                                                                                                                                |
| --------------- | ------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Drizzle         | `drizzle-kit migrate`                                                                             | With `dbCredentials: { url: process.env.DATABASE_URL }` in `drizzle.config.ts`. Keep `drizzle-kit`'s own check (nothing left to `generate`) for what Drizzle models. |
| Prisma          | `prisma migrate deploy`                                                                           | With `url = env("DATABASE_URL")` in the datasource.                                                                                                                  |
| Kysely          | `node migrate.ts`                                                                                 | A script that runs `Migrator.migrateToLatest()` on a `PostgresDialect` connected to `process.env.DATABASE_URL`.                                                      |
| Plain SQL files | `for f in migrations/*.sql; do psql -v ON_ERROR_STOP=1 -f "$f" "$DATABASE_URL" \|\| exit 1; done` |                                                                                                                                                                      |

Every dump leaves out owners, privileges and tablespaces, which name one server's roles. Changing data in migrations works, but the snapshot only keeps the schema.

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

## Check it in CI

Without `--write` nothing is written, and the command fails if `schema.sql` is missing or would change. Run it that way in CI, and it fails when someone changed the migrations without regenerating `schema.sql`, or edited it by hand:

```sh
npx pg-dolly-schema --migrate 'drizzle-kit migrate'
```

The error ends with how to update the file: run the same command with `--write`.

## As an Nx target

Set the command in `env`, not as an option. Nx passes options to the command in double quotes, where the shell expands `$DATABASE_URL` before the migrations see the database they should migrate:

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

With [nx-lifecycle](/packages/nx-lifecycle/), bind it to a stage before the tests, so the tests always build from a current `schema.sql`.

## Next steps

- [API and CLI](/packages/pg-dolly-schema/reference/api): every option and error.
- [pg-dolly](/packages/pg-dolly/getting-started): a database per test, cloned from `schema.sql`.
