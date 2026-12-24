---
description: How pg-dolly builds templates, clones them, marks what it made, tells live runs from crashed ones, and cleans up.
---

# How it works

## Templates

`template(sql)` hashes the SQL and looks for a template with that name (`<prefix>_t_<hash>`). If none exists:

1. It creates a database from `template0` under a temporary name, and runs the SQL in it.
2. It marks it as a template nothing can connect to: `IS_TEMPLATE true ALLOW_CONNECTIONS false`.
3. It renames it to the real name. A rename is atomic, so a half-built template never has the real name, even if the run building it crashes.

Runs building the same template wait for each other on an advisory lock on its name, then find it built. A template that allows connections may have been changed since it was built, so it is dropped and built again rather than reused.

If the SQL fails, `template()` rejects with the error from Postgres. Nothing is left behind, and the next call tries again.

## Clones

`clone()` is `CREATE DATABASE … TEMPLATE`, which copies the template's data rather than running the SQL again. Its cost depends on the size of the template (small, for a schema with few rows), not on what it took to build it.

Clones are named by run (`<prefix>_<run>_<n>`), so parallel runs never pick the same name. Each gets the [`settings`](/packages/pg-dolly/reference/api#options) again, since a clone doesn't inherit database settings. The template was built with them too, and they are part of its hash.

## Markers

Every database pg-dolly creates has the prefix _and_ a marker, which is a JSON comment on the database with the prefix and the run it belongs to. It only ever drops databases that have both. A database that happens to start with the prefix is left alone.

`CREATE DATABASE` can't set a comment in the same step, so a run that crashes right between creating a database and marking it leaves one without a marker. Its name (`<prefix>_<run>_<n>`) still says which run made it, so a database with no comment and exactly that name is dropped like the rest of that run's, once its run lock is free. A kept clone always has a marker, so this never drops one.

## Runs

Tests usually share a server with a developer's own databases, and many runs share it at once (parallel processes, other packages' tests, other branches). Two kinds of advisory lock keep the runs apart.

- Each `PgDolly` holds an advisory lock on its own run id until it closes. Postgres releases the lock when the connection ends, even after a crash, so a run that can take another run's lock knows that run is gone.
- Each run holds a shared lock on every template it uses. Dropping an unused template needs that lock exclusively, so no run drops a template another is cloning.

## Cleanup

- `close()` drops this run's clones, except those kept, all at once rather than after each test, because dropping a database forces a checkpoint, and once per test adds up. A test can drop its own sooner with `drop()`, to free its [disk space](/packages/pg-dolly/guides/test-runners#disk-space).
- `connect()` drops what other runs left behind. That's the clones of runs that ended without closing, templates no run has used for `retainMs`, and kept clones older than `retainMs`. It leaves databases of other roles, which only they can drop. Two roles sharing a prefix would find each other's templates, whose tables they can't use, so `template()` fails with `PgDollyTemplateOwnerError`: give each role its own prefix.
- `close()` and `drop()` run `DROP DATABASE`, which waits 5 seconds for connections to the clone to close, as `pool.end()` in `pg` [resolves before they have](https://github.com/brianc/node-postgres/issues/2328). If a test left one open, `DROP DATABASE … WITH (FORCE)` then ends it. `close()` waits only once, however many clones have one open.
- What other runs left behind is dropped with `FORCE` straight away.

`keep()` marks the clone as it is called, so it is kept even if the run is killed before it closes. Kept clones wait for `retainMs`, rather than the very next run, so another package's tests started right after don't drop a database someone is looking at.

To drop a prefix's kept clones and templates now, connect with `retainMs: 0` and close again. That leaves only what a run still going is using:

```ts
import { PgDolly } from 'pg-dolly';

const dolly = await PgDolly.connect({ prefix: 'pg_dolly', retainMs: 0 });
await dolly.close();
```

## Speed

Measured on a laptop (Postgres 18.6 in Docker), for schemas where each table has a primary key, an index and a foreign key:

| Tables | Build the template (once) | Clone (per test) | Drop at `close()` (per test) |
| ------ | ------------------------- | ---------------- | ---------------------------- |
| 10     | 20-45 ms                  | 7-14 ms          | 2 ms                         |
| 100    | 70 ms                     | 13-24 ms         | 2 ms                         |
| 500    | 300 ms                    | 50-60 ms         | 3 ms                         |

Connecting to a clone and running a first query takes another 4 ms or so.

These are for a server with durability off (`fsync`, `synchronous_commit` and `full_page_writes`), which is how a test server should run. With Postgres's defaults, clones take about twice as long, and each drop waits for a checkpoint that writes the clone to disk: 0.2 s per test for 10 tables, and over a second for 500, all of it spent in `close()`. Dropping in parallel doesn't help much, because the time goes to writing the clones out, which the first checkpoint does either way.

```sh
docker run -e POSTGRES_PASSWORD=postgres -p 5432:5432 postgres:18 \
    -c fsync=off -c synchronous_commit=off -c full_page_writes=off
```
