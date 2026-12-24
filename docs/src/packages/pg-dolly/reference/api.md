---
description: PgDolly.connect and its options, template, clone, keep, close, dumpSchema, and pg-dolly's errors.
---

# API

## `PgDolly.connect(options?)`

Connects to the server, and drops what earlier runs left behind (see [Cleanup](/packages/pg-dolly/guides/how-it-works#cleanup)).

```ts
import { PgDolly } from 'pg-dolly';

const dolly = await PgDolly.connect({ prefix: 'app_test', retainMs: 60 * 60_000 });
```

**Returns** `Promise<PgDolly>`.

**Throws** [`PgDollyMissingUrlError`](#errors) without `url` or `DATABASE_URL`, [`PgDollyConnectionError`](#errors) if the server can't be reached or refuses the connection, [`PgDollyPrefixError`](#errors) for an invalid prefix, and [`PgDollyRetainMsError`](#errors) for an invalid `retainMs`.

### Options

| Option     | Type                                 | Default                    | Description                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| ---------- | ------------------------------------ | -------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `url`      | `string`                             | `process.env.DATABASE_URL` | Server to connect to, as a `postgres://` URL, as a user that can create databases. The URLs of clones differ from it only in the database name.                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| `prefix`   | `string`                             | `'pg_dolly'`               | Start of every database name it creates: 1-20 lowercase letters, digits and underscores, starting with a letter.                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| `settings` | `Record<string, string \| string[]>` | `defaultSettings`          | Settings of every database, as `ALTER DATABASE … SET`. A list is a setting that takes several values (`search_path: ['app', 'public']`). Names are case-insensitive, as in Postgres. Merged over the exported `defaultSettings`, which pin the settings `initdb` takes from the machine: `TimeZone: 'UTC'`, `DateStyle: 'ISO, MDY'`, `lc_monetary`, `lc_numeric` and `lc_time: 'C'`, and `default_text_search_config: 'pg_catalog.simple'`. Templates are built with them, and they are part of the template's hash. The collation isn't a setting: databases get the server's. |
| `retainMs` | `number`                             | `86_400_000` (a day)       | How long a template no run has used is kept, and a clone kept from a failed test. A finite number of at least 0.                                                                                                                                                                                                                                                                                                                                                                                                                                                                |

## `dolly.template(sql, options?)`

Gets the template for a schema, building it unless an earlier run already did. Calls with the same SQL share one template, and templates are built one at a time.

| Parameter      | Type     | Description                                                                                                                                                                                   |
| -------------- | -------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `sql`          | `string` | The schema, e.g. a committed `schema.sql`. An empty string gives an empty database, e.g. to run migrations in.                                                                                |
| `options.seed` | `string` | SQL run after the schema, on a connection of its own, for data every test starts from. Part of the hash. See [Data every test needs](/packages/pg-dolly/guides/schema#data-every-test-needs). |

**Returns** `Promise<DollyTemplate>`:

| Property  | Type                           | Description                                       |
| --------- | ------------------------------ | ------------------------------------------------- |
| `name`    | `string`                       | `<prefix>_t_<hash>`.                              |
| `hash`    | `string`                       | Hash of the SQL: the schema, and the seed if any. |
| `clone()` | `() => Promise<DollyDatabase>` | See [below](#template-clone).                     |

**Rejects** with the error from Postgres if the SQL fails. Nothing is left behind, and the next call tries again. After `close()`, with [`PgDollyClosedError`](#errors). With [`PgDollyTemplateOwnerError`](#errors) when another role built the template with this prefix, as its tables belong to that role.

## `template.clone()`

Creates a fresh database from the template, for one test.

**Returns** `Promise<DollyDatabase>`:

| Property                  | Type                  | Description                                                                                                                                                                                                                                                                                         |
| ------------------------- | --------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `name`                    | `string`              | Database name, starting with the prefix.                                                                                                                                                                                                                                                            |
| `url`                     | `string`              | Connection URL: the server's, with this database's name.                                                                                                                                                                                                                                            |
| `keep()`                  | `() => void`          | Keeps the database when `close()` drops the rest, and prints its name. It is kept from then on, even if the process is killed. A later run drops it once `retainMs` has passed. Throws [`PgDollyClosedError`](#errors) once `close()` is called, and [`PgDollyDroppedError`](#errors) once dropped. |
| `drop()`                  | `() => Promise<void>` | Drops the database now, rather than at `close()`, to free its disk space. Does nothing to one that was kept, so it can always follow a test.                                                                                                                                                        |
| `[Symbol.asyncDispose]()` | `() => Promise<void>` | The same as `drop()`, for `await using`.                                                                                                                                                                                                                                                            |

**Rejects** after `close()`, with [`PgDollyClosedError`](#errors).

## `dolly.close()`

Drops this run's clones, except those kept, and closes the connection. Calling it again does nothing.

Close every connection to the clones first. Connections get 5 seconds to finish closing, then dropping a database ends any left open.

**Returns** `Promise<void>`.

## `dumpSchema(url, options?)`

Dumps a database's schema with `pg_dump --schema-only`, so the same schema always gives the same text: no version comments in its header, no `\restrict` lines around it, and no owners, privileges or tablespaces. Everything else is as `pg_dump` wrote it. See [`dumpSchema`](/packages/pg-dolly/guides/schema#dumpschema).

| Parameter      | Type       | Description                                                                                                                                                                                                                            |
| -------------- | ---------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `url`          | `string`   | Database to dump, as a `postgres://` URL.                                                                                                                                                                                              |
| `options.data` | `string[]` | Tables to dump the rows of too, after the schema, as `pg_dump --table` patterns. As `INSERT`s, with the sequences they own set to match. For a migration tool's own table, so a database built from the dump knows its migrations ran. |

Needs `pg_dump` on the `PATH`, at least the server's major version. The URL's password (or its `password` parameter) is passed to `pg_dump` in `PGPASSWORD`, never on its command line, and no error has it.

**Returns** `Promise<string>`, which can be passed to `template()` as it is.

**Rejects** with [`PgDollyDumpError`](#errors) if `url` isn't a URL, its password isn't valid percent-encoding, or `pg_dump` fails.

## Errors

Every error pg-dolly throws extends `PgDollyError`.

| Error                       | When                                                                                                                                                                                                                                                                              |
| --------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `PgDollyMissingUrlError`    | Neither `url` nor `DATABASE_URL` is set.                                                                                                                                                                                                                                          |
| `PgDollyConnectionError`    | The server can't be reached, or refused the connection. The message says which server and why, never the password. Has `address`, and `pg`'s error as `cause`.                                                                                                                    |
| `PgDollyPrefixError`        | The prefix can't start a database name. Has `prefix`.                                                                                                                                                                                                                             |
| `PgDollyRetainMsError`      | `retainMs` isn't a finite number of at least 0. Has `retainMs`.                                                                                                                                                                                                                   |
| `PgDollyTemplateOwnerError` | Another role built the template. Has `template`, its name. Give each role a `prefix` of its own.                                                                                                                                                                                  |
| `PgDollyDroppedError`       | `keep()` was called on a clone `drop()` already dropped. Has `database`, its name.                                                                                                                                                                                                |
| `PgDollyClosedError`        | Used after `close()`.                                                                                                                                                                                                                                                             |
| `PgDollyDumpError`          | `dumpSchema()` failed: `url` isn't a URL or its password isn't valid percent-encoding, `pg_dump` isn't on the `PATH`, or it failed (it can't connect, or a `data` table doesn't exist). The message has what `pg_dump` printed. Has `exitCode`, `null` when `pg_dump` didn't run. |

```ts
import { PgDolly, PgDollyPrefixError } from 'pg-dolly';

try {
    await PgDolly.connect({ prefix: 'Not-Valid' });
} catch (error) {
    if (error instanceof PgDollyPrefixError) {
        error.prefix;
        //    ^?
    }
}
```

## Types

`PgDollyOptions`, `DollyTemplate` and `DollyDatabase` are exported as types.
