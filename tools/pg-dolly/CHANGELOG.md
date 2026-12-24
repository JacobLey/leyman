# pg-dolly

## 0.6.2

### Patch Changes

- 1a9854e: `close()` and `drop()` give connections up to 5 seconds to close before ending them. `pool.end()` in `pg` resolves before its connections have closed, so a clone dropped right after could end one of them, and the pool's `error` event failed the test.

## 0.6.1

### Patch Changes

- dfa51d3: The README's advice for keeping `schema.sql` up to date follows `pg-dolly-schema`, which now only writes the file with `--write`, and otherwise checks it.

## 0.6.0

### Minor Changes

- c05316f: `connect()` rejects with a `PgDollyConnectionError` when the server can't be reached or refuses the connection. Its message says which server, whether that came from `DATABASE_URL`, and why. `pg`'s own error is its `cause`.
- c05316f: A clone can be dropped before `close()`, with `database.drop()` or `await using`, to free its disk space: about 8 MB each, held until the run closes. It leaves a clone that was kept, so it can follow every test.

### Patch Changes

- c05316f: `keep()` takes effect at once. A clone kept by a run that was killed before `close()` used to be dropped by the next run.
- c05316f: `connect()` leaves the databases of other roles alone, rather than failing on one it can't drop. When another role built the template with the same prefix, `template()` rejects with a `PgDollyTemplateOwnerError`, which says to use another prefix.
- eb8b79a: `dumpSchema()` no longer changes text inside the dump. It used to collapse runs of blank lines everywhere, and drop any line starting with `\restrict`, so a function, default, comment or row holding either came back different from what the database had. Now it only drops the lines that vary from the header and the end, and the rest is as `pg_dump` wrote it.
  
  The blank lines `pg_dump` puts between statements are therefore kept, so an existing `schema.sql` differs from a new dump in blank lines alone, and `pg-dolly-schema --check` fails on it once. Run `pg-dolly-schema` again and commit the file.

## 0.5.1

### Patch Changes

- 27f61e4: The README states the supported Node.js version (22.12 or later), and that its examples need `pg` and `@types/pg` installed in the project, since pg-dolly's own `pg` dependency isn't importable from it.
- 2246467: Type-check the README's examples against the package's types.
- 46bec35: `package.json` `types` names the declaration file (`.d.ts`), rather than the JavaScript file beside it. TypeScript resolved both to the same declarations, so nothing changes for consumers.

## 0.5.0

### Minor Changes

- 4de8746: - `dumpSchema()` passes the URL's password (or a `password` query parameter) to `pg_dump` in `PGPASSWORD` rather than on its command line, so it no longer shows in process lists or errors.
  - A failure rejects with the new `PgDollyDumpError`, which has `exitCode` and `pg_dump`'s output but not the URL. A `url` that isn't a URL, or has an invalid percent-encoded password, rejects with it too.

### Patch Changes

- 4de8746: - A template's `seed` runs on its own connection after the schema's, so it sees the database's `search_path`. A seed naming a table without its schema, after a `pg_dump` schema, no longer fails with `relation "…" does not exist`.

## 0.4.1

### Patch Changes

- 754dbcc: Bring the WHY file in line with its docs site page, which is now generated from it, and drop its centered header, contents list and horizontal rules.

## 0.4.0

### Minor Changes

- 1939de1: Reject a `retainMs` that isn't a finite number of at least 0 with the new `PgDollyRetainMsError`. Before, `NaN` silently turned off dropping old templates and kept clones, and a negative number dropped kept clones on the next run.

## 0.3.2

### Patch Changes

- 9c82c6d: Rewrite the README (and WHY file, where there is one) to introduce the problem before the package, in plainer prose.

## 0.3.1

### Patch Changes

- a66d307: Require Node.js 22.12.0 or later (`engines.node` was `>=22`). 22.12.0 is the oldest Node.js where the test runner starts, since mocha needs `require()` of ES modules, so it is the oldest version the package is tested on. Nothing changed for Node.js 22.12 and later.

## 0.3.0

### Minor Changes

- 8461cca: Supports Node.js 22: `engines.node` is now `>=22`, down from `>=24`. The package uses no API newer than Node.js 22 has, and is built and tested against it.

## 0.2.1

### Patch Changes

- 7e4c3b2: `homepage` points at the package's docs site page, which the README links too.
- 86e2c1f: Document in the README that `connect()` and `dumpSchema()` reject rather than throw, that `template()` rejects after `close()`, and which types are exported.

## 0.2.0

### Minor Changes

- 9da6083: `settings` replaces `timeZone`: every database pg-dolly creates, the template while it is built included, gets the same database settings. The defaults (`defaultSettings`) pin what `initdb` takes from the machine (`TimeZone`, `DateStyle`, `lc_monetary`, `lc_numeric`, `lc_time` and `default_text_search_config`), so the server's configuration doesn't change what queries return. Settings are part of the template's hash, and an invalid one fails `template()` rather than every clone.

### Patch Changes

- ebb730f: `keep()` throws `PgDollyClosedError` once `close()` is called, rather than printing that it kept a database `close()` dropped.
- 5d573ca: Treat setting names as case-insensitive, as Postgres does. `settings: { TIMEZONE: 'America/New_York' }` used to be overridden by the default `TimeZone: 'UTC'`, as both were set and the default sorted last. Templates are built once again, as the names in their hash are now lowercase.
- 9da6083: A database a run crashed between creating and marking is dropped like the rest of what the run left: its name, with no comment, still says which run made it.

## 0.1.0

### Minor Changes

- ad1d881: `dumpSchema(url, { data })` dumps the rows of the tables given too, after the schema, as `INSERT`s with the sequences they own set to match: for a migration tool's own table, so a database built from the dump knows its migrations ran.
- 38836cd: `dumpSchema(url)` dumps a database's schema with `pg_dump`, normalized so the same schema always gives the same text, and so `template()` (or any client) can run it. Options also accept `undefined`, for callers with `exactOptionalPropertyTypes`.
- 92dfdd2: `template(sql, { seed })` runs SQL after the schema, into the template, for data every test starts from. The seed is part of the template's hash, so a changed seed builds a new template.
- 7a53e51: A fresh Postgres database for every test, cloned from a template built once from the schema's SQL. Templates are kept between runs, named by the hash of the SQL. Only databases with its prefix and marker are ever dropped, a failed test's database can be kept to inspect, and what a crashed run left behind is dropped by the next run.
