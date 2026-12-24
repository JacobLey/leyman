<div style="text-align:center">

# pg-dolly

A fresh Postgres database for every test, cloned from a template built once from your schema's SQL.

[![npm package](https://badge.fury.io/js/pg-dolly.svg)](https://www.npmjs.com/package/pg-dolly)
[![License](https://img.shields.io/npm/l/pg-dolly.svg)](https://github.com/JacobLey/leyman/blob/main/tools/pg-dolly/LICENSE)

</div>

Tests that use Postgres should each start from the same state: the schema, and nothing a developer's database happens to hold or a previous test left behind. The usual shortcuts each give something up. Rolling back a transaction after each test means nothing is ever committed, so a test can't check a `LISTEN`, a lock or what a second connection sees. Clearing one shared database between tests means they can't run in parallel.

`pg-dolly` gives each test a Postgres database of its own. It builds a template from your schema's SQL once, and each test gets a copy of it (`CREATE DATABASE … TEMPLATE`), which takes [about 20 ms](#speed) for a schema of 100 tables. The template is kept between runs under a hash of the SQL, so it's only built again when the schema changes.

It can share a server with your dev databases and with other test runs, since it only drops databases it created, and parallel runs each get their own. A failed test's database is kept so you can look at it. Everything else is dropped, including whatever a crashed run left behind.

pg-dolly takes SQL and gives back a connection URL, so it works with any migration tool, database client and test runner. It doesn't start a server for you, and needs one in `DATABASE_URL`. If your code never commits, listens or races connections, a transaction rolled back per test is cheaper.

The name comes from Dolly the sheep. The design follows Go's [pgtestdb](https://github.com/peterldowns/pgtestdb). For why each test gets a database, and how runs stay out of each other's way, see [WHY-PG-DOLLY.md](https://github.com/JacobLey/leyman/blob/main/tools/pg-dolly/WHY-PG-DOLLY.md). Guides for each test runner, and the full reference, are on the [docs site](https://jacobley.github.io/leyman/packages/pg-dolly/).

## Contents

- [Install](#install)
- [Example](#example)
- [The schema](#the-schema)
- [In tests](#in-tests)
- [Data every test needs](#data-every-test-needs)
- [Speed](#speed)
- [How it works](#how-it-works)
- [API](#api)
  - [PgDolly.connect](#pgdollyconnectoptions)
  - [dolly.template](#dollytemplatesql-options)
  - [template.clone](#templateclone)
  - [dolly.close](#dollyclose)
  - [dumpSchema](#dumpschemaurl-options)
  - [Errors](#errors)
- [Compared to alternatives](#compared-to-alternatives)

## Install

```sh
npm i --save-dev pg-dolly
```

ESM only, for Node.js 22.12 or later. Its one dependency is [`pg`](https://www.npmjs.com/package/pg), for its own admin connection. Tests connect with whatever client the project uses. The examples below use `pg` for that too, so they need `pg` (and `@types/pg`) installed in the project itself.

It needs a Postgres server in `DATABASE_URL` (e.g. `postgres://postgres:postgres@localhost:5432/postgres`), as a user that can create databases. Without one, it fails rather than skipping the tests.

## Example

```ts
import { readFile } from 'node:fs/promises';
import pg from 'pg';
import { PgDolly } from 'pg-dolly';

// Once, before the tests
const dolly = await PgDolly.connect();
const template = await dolly.template(await readFile('schema.sql', 'utf8'));

// For each test
const database = await template.clone();
const client = new pg.Client({ connectionString: database.url });
await client.connect();
await client.query("INSERT INTO item (id, name) VALUES (1, 'dolly')");
await client.end();

// If the test failed, keep its database to look at
database.keep();

// At the end of the run: drops every clone not kept
await dolly.close();
```

## The schema

The template is built from plain SQL, usually a `schema.sql` committed next to your migrations, holding what they build:

```sql
CREATE TABLE public.item (
    id integer PRIMARY KEY,
    name text NOT NULL
);

CREATE FUNCTION public.announce_item() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    PERFORM pg_notify('item_added', NEW.name);
    RETURN NEW;
END;
$$;

CREATE TRIGGER announce_item AFTER INSERT ON public.item
    FOR EACH ROW EXECUTE FUNCTION public.announce_item();
```

Because it's SQL, everything a migration can create (triggers, functions, views, extensions) is in every test database, not only what an ORM models.

Don't write it by hand. [`pg-dolly-schema`](https://www.npmjs.com/package/pg-dolly-schema) runs your migrate command (`drizzle-kit migrate`, `prisma migrate deploy`, ...) on an empty database, and with `--write` dumps the result to `schema.sql`. Run it without `--write` in CI, and it fails when the file is out of date. The [OpenAPI demo's server](https://github.com/JacobLey/leyman/tree/main/demos/openapi/server) does this with Drizzle. To run migrations in each test instead, start from `template('')`, an empty database.

## In tests

pg-dolly doesn't depend on a test runner. Whatever you use, the pattern is the same:

- Once per suite or file, call `connect()` and `template()` before the tests, and `close()` after them. Only the first to ask for a template builds it.
- For each test that needs a database, call `clone()` before it, and `keep()` after it if it failed.

With [mocha-chain](https://www.npmjs.com/package/mocha-chain), all of that lives in one helper file, and the clone reaches each test as a typed fixture.

`test/helpers/database.ts`:

<!-- twoslash
/// <reference types="node" />
-->

```ts
import { readFile } from 'node:fs/promises';
import { before } from 'mocha-chain';
import { PgDolly } from 'pg-dolly';

const schema = await readFile(new URL('../../schema.sql', import.meta.url), 'utf8');

/**
 * A database of its own for each test of the suite it's called in. A failed test's is kept.
 */
export const withDatabase = () => {
    const withDolly = before(async () => ({ dolly: await PgDolly.connect() }));
    withDolly.after(async ({ dolly }) => {
        await dolly.close();
    });
    const withClone = withDolly
        // Built by the first suite to ask for it, and found on the server by every other
        .before(async ({ dolly }) => ({ template: await dolly.template(schema) }))
        .beforeEach(async ({ template }) => ({ database: await template.clone() }));
    withClone.afterEach(function ({ database }) {
        if (this.currentTest?.state === 'failed') {
            database.keep();
        }
    });
    return withClone;
};
```

Every hook is inside `withDatabase()`, so it belongs to the suite that calls it. At the top level of the helper they would be root hooks of the first test file to import it: a process evaluates a module once, so with Mocha's `--parallel`, where a process runs several files, the other files' tests would have no database. A suite pays about 10 ms for a connection of its own, and the template is still built once: whichever process asks first builds it, and it stays on the server for the rest, and for later runs.

`test/items.spec.ts`:

<!-- twoslash
/// <reference types="node" />
// @filename: helpers/database.ts
import { readFile } from 'node:fs/promises';
import { before } from 'mocha-chain';
import { PgDolly } from 'pg-dolly';

const schema = await readFile(new URL('../../schema.sql', import.meta.url), 'utf8');

/**
 * A database of its own for each test of the suite it's called in. A failed test's is kept.
 */
export const withDatabase = () => {
    const withDolly = before(async () => ({ dolly: await PgDolly.connect() }));
    withDolly.after(async ({ dolly }) => {
        await dolly.close();
    });
    const withClone = withDolly
        // Built by the first suite to ask for it, and found on the server by every other
        .before(async ({ dolly }) => ({ template: await dolly.template(schema) }))
        .beforeEach(async ({ template }) => ({ database: await template.clone() }));
    withClone.afterEach(function ({ database }) {
        if (this.currentTest?.state === 'failed') {
            database.keep();
        }
    });
    return withClone;
};
// @filename: items.spec.ts
-->

```ts
import { once } from 'node:events';
import { expect } from 'chai';
import { suite } from 'mocha-chain';
import pg from 'pg';
import { withDatabase } from './helpers/database.js';

suite('Items', () => {
    const withPool = withDatabase().beforeEach(({ database }) => ({
        // Keep pools small: every test shares the server's `max_connections`
        pool: new pg.Pool({ connectionString: database.url, max: 2 }),
    }));
    withPool.afterEach(async ({ pool }) => {
        await pool.end();
    });

    withPool.test('Adds an item', async ({ pool }) => {
        await pool.query("INSERT INTO item (id, name) VALUES (1, 'dolly')");

        const { rows } = await pool.query('SELECT name FROM item');
        expect(rows).to.deep.equal([{ name: 'dolly' }]);
    });

    withPool.test('Announces each item added', async ({ database, pool }) => {
        const listener = new pg.Client({ connectionString: database.url });
        await listener.connect();
        await listener.query('LISTEN item_added');
        const announced = once(listener, 'notification');

        await pool.query("INSERT INTO item (id, name) VALUES (1, 'dolly')");

        const [notification] = await announced;
        expect(notification.payload).to.equal('dolly');
        await listener.end();
    });
});
```

The second test only works because the insert commits. In a transaction rolled back after the test, the notification would never be sent.

The docs site shows the same with [Mocha and Vitest](https://jacobley.github.io/leyman/packages/pg-dolly/guides/test-runners).

## Data every test needs

Data most tests need (reference rows, a default account) shouldn't go in `schema.sql`, which holds what the migrations build. Pass it as a seed instead. It runs once, after the schema, and every clone starts with it. It runs on a connection of its own, as a test's would, so unqualified names resolve with the database's `search_path`, even after a dumped schema empties it for its own session:

<!-- twoslash
/// <reference types="node" />
import { readFile } from 'node:fs/promises';
import type { PgDolly } from 'pg-dolly';
declare const dolly: PgDolly;
-->

```ts
const template = await dolly.template(await readFile('schema.sql', 'utf8'), {
    seed: await readFile('test/seed.sql', 'utf8'),
});
```

The seed is part of the template's hash, like the schema, so changing it builds a new template. That's why it's SQL rather than a function: pg-dolly can't tell when a function's output would change.

Data only a few tests need is better inserted by those tests, after cloning, where it's visible next to what it's for.

## Speed

Measured on a laptop (Postgres 18.6 in Docker), for schemas where each table has a primary key, an index and a foreign key:

| Tables | Build the template (once) | Clone (per test) | Drop at `close()` (per test) |
| ------ | ------------------------- | ---------------- | ---------------------------- |
| 10     | 20-45 ms                  | 7-14 ms          | 2 ms                         |
| 100    | 70 ms                     | 13-24 ms         | 2 ms                         |
| 500    | 300 ms                    | 50-60 ms         | 3 ms                         |

Connecting to a clone and running a first query takes another 4 ms or so.

These are for a server with durability off (`fsync`, `synchronous_commit` and `full_page_writes`), which is how a test server should run. With Postgres's defaults, clones take about twice as long, and each drop waits for a checkpoint that writes the clone to disk: 0.2 s per test for 10 tables, and over a second for 500, all of it spent in `close()`. For a server only tests use:

```sh
docker run -e POSTGRES_PASSWORD=postgres -p 5432:5432 postgres:18 \
    -c fsync=off -c synchronous_commit=off -c full_page_writes=off
```

A clone takes about 8 MB of disk, however small the schema, as it has Postgres's own catalogs. They are held until `close()`, so 100 tests that share one `PgDolly` take about 800 MB, which is memory when the data is on a `tmpfs`. Closing once per suite, as the helper above does, keeps that to one suite's. In a long suite, `drop()` each clone after its test (or declare it with `await using`):

<!-- twoslash
import type { DollyTemplate } from 'pg-dolly';
declare const template: DollyTemplate;
-->

```ts
const database = await template.clone();
try {
    // The test
} finally {
    // Leaves it when the test called `keep()`
    await database.drop();
}
```

## How it works

- `template(sql)` hashes the SQL and looks for a template with that name. If there isn't one, it creates a database (from `template0`), runs the SQL in it, marks it as a template nothing can connect to (`IS_TEMPLATE true ALLOW_CONNECTIONS false`), then renames it to the real name. A rename is atomic, so a half-built template never has the real name. Runs building the same template wait for each other on an advisory lock. A template that allows connections again may have been changed, so it's dropped and built again.
- `clone()` is `CREATE DATABASE … TEMPLATE`, which copies the template's files rather than running the SQL again. A clone doesn't inherit database settings, so each gets `settings` again.
- Every database pg-dolly creates has the prefix and a JSON comment marking it, with the run it belongs to. It only drops databases that have both, or no comment at all and a name only it gives (`<prefix>_<run>_<n>`), which a run that crashed before marking one leaves.
- Each `PgDolly` holds an advisory lock on its own run id until it closes. A run that can take another run's lock knows that run is gone, and drops what it left. Each run also holds a shared lock on the templates it uses, so no other run drops them as unused.
- `close()` drops the run's clones, except those kept and those already dropped. `connect()` drops the clones of runs that ended without closing, templates no run has used for `retainMs`, and kept clones that old. It leaves those of other roles, which only they can drop.

To drop a prefix's kept clones and templates now, rather than after `retainMs`, connect with `retainMs: 0` and close again. That leaves only what a run still going is using:

<!-- twoslash
import { PgDolly } from 'pg-dolly';
-->

```ts
const dolly = await PgDolly.connect({ prefix: 'pg_dolly', retainMs: 0 });
await dolly.close();
```

## API

### `PgDolly.connect(options?)`

Connects to the server, and drops what earlier runs left behind (see [How it works](#how-it-works)).

**Returns** `Promise<PgDolly>`

**Rejects** with `PgDollyMissingUrlError` without `url` or `DATABASE_URL`, `PgDollyConnectionError` if the server can't be reached or refuses the connection, `PgDollyPrefixError` for an invalid prefix, and `PgDollyRetainMsError` for an invalid `retainMs`.

#### Options

| Option     | Type                                 | Default                    | Description                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| ---------- | ------------------------------------ | -------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `url`      | `string`                             | `process.env.DATABASE_URL` | Server to connect to, as a `postgres://` URL. The URLs of clones differ from it only in the database name.                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| `prefix`   | `string`                             | `'pg_dolly'`               | Start of every database name it creates: 1-20 lowercase letters, digits and underscores, starting with a letter.                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| `settings` | `Record<string, string \| string[]>` | `defaultSettings`          | Settings of every database, as `ALTER DATABASE … SET`. A list is a setting that takes several values (`search_path: ['app', 'public']`). Names are case-insensitive, as in Postgres. Merged over the exported `defaultSettings`, which pin the settings `initdb` takes from the machine: `TimeZone: 'UTC'`, `DateStyle: 'ISO, MDY'`, `lc_monetary`, `lc_numeric` and `lc_time: 'C'`, and `default_text_search_config: 'pg_catalog.simple'`. Templates are built with them, and they are part of the template's hash. The collation isn't a setting: databases get the server's. |
| `retainMs` | `number`                             | `86_400_000` (a day)       | How long a template no run has used is kept, and a clone kept from a failed test. A finite number of at least 0.                                                                                                                                                                                                                                                                                                                                                                                                                                                                |

### `dolly.template(sql, options?)`

Gets the template for a schema, building it unless an earlier run already did. Calls with the same SQL share one template, and templates are built one at a time.

| Parameter      | Type     | Description                                                                                                                                 |
| -------------- | -------- | ------------------------------------------------------------------------------------------------------------------------------------------- |
| `sql`          | `string` | The schema, e.g. a committed `schema.sql`. An empty string gives an empty database, e.g. to run migrations in.                              |
| `options.seed` | `string` | SQL run after the schema, on a connection of its own, for data every test starts from. See [Data every test needs](#data-every-test-needs). |

**Returns** `Promise<DollyTemplate>`: `{ name, hash, clone }`, where `hash` is the hash of the SQL (schema and seed), and `name` is `<prefix>_t_<hash>`.

**Rejects** with the error from Postgres if the SQL fails. Nothing is left behind, and the next call tries again. After `close()`, with `PgDollyClosedError`. With `PgDollyTemplateOwnerError` when another role built the template with this prefix, as its tables belong to that role.

### `template.clone()`

Creates a fresh database from the template, for one test.

**Returns** `Promise<DollyDatabase>`:

| Property                  | Type                  | Description                                                                                                                                                                                                                                                                   |
| ------------------------- | --------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `name`                    | `string`              | Database name, starting with the prefix.                                                                                                                                                                                                                                      |
| `url`                     | `string`              | Connection URL: the server's, with this database's name.                                                                                                                                                                                                                      |
| `keep()`                  | `() => void`          | Keeps the database when `close()` drops the rest, and prints its name. It is kept from then on, even if the process is killed. A later run drops it once `retainMs` has passed. Throws `PgDollyClosedError` once `close()` is called, and `PgDollyDroppedError` once dropped. |
| `drop()`                  | `() => Promise<void>` | Drops the database now, rather than at `close()`, to free its disk space. Does nothing to one that was kept, so it can always follow a test.                                                                                                                                  |
| `[Symbol.asyncDispose]()` | `() => Promise<void>` | The same as `drop()`, for `await using`.                                                                                                                                                                                                                                      |

### `dolly.close()`

Drops this run's clones, except those kept, and closes the connection. Calling it again does nothing. After it, `template()` and `clone()` reject with `PgDollyClosedError`, and `keep()` throws it.

Close the tests' connections to their clones first. Connections get 5 seconds to finish closing, then dropping a database ends any left open.

### `dumpSchema(url, options?)`

Dumps a database's schema with `pg_dump --schema-only`, so the same schema always gives the same text: without the version comments in its header, and without the `\restrict` lines around it (psql meta-commands with a random key, which no other client could run). Everything else is as `pg_dump` wrote it, so the text in a function, a default or a comment is exactly what the database holds. Owners, privileges and tablespaces are left out, as they name one server's roles. The result can be passed to `template()` as is.

`options.data` lists tables to dump the rows of too, after the schema, as `INSERT`s (any client can run them, unlike `COPY`), with the sequences they own set to match. It's for a migration tool's own table (`drizzle.__drizzle_migrations`), so a database built from the dump knows its migrations ran.

Needs `pg_dump` on the `PATH`, at least the server's major version. The URL's password (or its `password` parameter) is passed to `pg_dump` in `PGPASSWORD`, never on its command line, where other users of the machine could see it, and no error has it.

**Returns** `Promise<string>`

**Rejects** with `PgDollyDumpError` if `url` isn't a URL, its password isn't valid percent-encoding, or `pg_dump` fails (it is not on the `PATH`, can't connect, or a `data` table doesn't exist).

To keep a committed `schema.sql` up to date, and check it in CI, use [`pg-dolly-schema`](https://www.npmjs.com/package/pg-dolly-schema).

### Errors

Every error `pg-dolly` throws extends `PgDollyError`. The types `PgDollyOptions`, `DollyTemplate`, `DollyDatabase`, `TemplateOptions`, `DatabaseSetting` and `DumpSchemaOptions` are exported too.

| Error                       | When                                                                                                                                                                                                                          |
| --------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `PgDollyMissingUrlError`    | Neither `url` nor `DATABASE_URL` is set.                                                                                                                                                                                      |
| `PgDollyConnectionError`    | The server can't be reached, or refused the connection. The message says which server and why, never the password. Has `address`, and `pg`'s error as `cause`.                                                                |
| `PgDollyPrefixError`        | The prefix can't start a database name. Has `prefix`.                                                                                                                                                                         |
| `PgDollyRetainMsError`      | `retainMs` isn't a finite number of at least 0. Has `retainMs`.                                                                                                                                                               |
| `PgDollyTemplateOwnerError` | Another role built the template. Has `template`, its name. Give each role a `prefix` of its own.                                                                                                                              |
| `PgDollyDroppedError`       | `keep()` was called on a clone `drop()` already dropped. Has `database`, its name.                                                                                                                                            |
| `PgDollyClosedError`        | Used after `close()`.                                                                                                                                                                                                         |
| `PgDollyDumpError`          | `dumpSchema()` failed: `url` isn't a URL or its password isn't valid percent-encoding, `pg_dump` isn't on the `PATH`, or it failed. The message has what `pg_dump` printed. Has `exitCode`, `null` when `pg_dump` didn't run. |

## Compared to alternatives

|                                                           | pg-dolly        | A transaction rolled back per test | One database, cleared between tests | Testcontainers             | PGlite                   |
| --------------------------------------------------------- | --------------- | ---------------------------------- | ----------------------------------- | -------------------------- | ------------------------ |
| Commits, `NOTIFY`, advisory locks, concurrent connections | ✅              | ❌                                 | ✅                                  | ✅                         | Limited (one connection) |
| Tests in parallel                                         | ✅              | ✅                                 | ❌                                  | ✅                         | ✅                       |
| Cost per test                                             | A database copy | Cheapest                           | Truncating every table              | A container, unless shared | An in-process database   |
| The real Postgres server                                  | ✅              | ✅                                 | ✅                                  | ✅                         | Postgres in WebAssembly  |
| Needs                                                     | A server        | A server                           | A server                            | Docker                     | Nothing                  |

[pgtestdb](https://github.com/peterldowns/pgtestdb) does the same in Go. See [WHY-PG-DOLLY.md](https://github.com/JacobLey/leyman/blob/main/tools/pg-dolly/WHY-PG-DOLLY.md#compared-to-alternatives) for the full comparison.
