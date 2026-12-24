---
description: Writing database tests that pass alone, in any order and in parallel, with a pg-dolly clone per test.
---

# Deterministic tests

Each test starts from the schema and nothing else, so it can be run alone, in any order, and in parallel. A few habits keep it that way:

- Put defaults in the schema (`DEFAULT now()`, `gen_random_uuid()`, sequences, constraints), so every clone has them. A default set by application code is one the tests have to remember to set.
- Don't assert values the database makes up (`now()`, generated ids) unless the test passes them in. Assert that an id is a UUID, or that a time is after the test started.
- Keep the server's configuration out. Every database gets the same [`settings`](/packages/pg-dolly/reference/api#options), including while the template is built. By default that's UTC, ISO dates, the `C` locale for money, numbers and times, and the `simple` text search configuration, rather than whatever `initdb` took from the machine. Set others, such as `search_path`, there too.
- Compare text in order only with a collation that is named (`ORDER BY name COLLATE "C"`, or on the column). The collation isn't a setting: a clone has the server's, and `a, B, c` in one is `B, a, c` in another. Or run the tests on a server with production's.
- Insert the data a test needs in the test (or a fixture builder next to it) after cloning, so what it starts from is visible next to it. Only data nearly every test needs belongs in a [seed](/packages/pg-dolly/guides/schema#data-every-test-needs).
- Keep pools small (a few connections), since every test of every parallel run shares the server's `max_connections`.
- Close connections before `close()`. Dropping a database ends any connection still open after 5 seconds, so a leak can't hang the run, but it slows it, and the client then sees an error.

## Debugging a failed test

Keep a failed test's database with `keep()`. Its name is printed, and it is left on the server for `retainMs` (a day by default):

```sh
psql "postgres://postgres:postgres@localhost:5432/pg_dolly_…"
```

A later run drops it once `retainMs` has passed. To clear the prefix's kept clones and templates sooner, run `PgDolly.connect({ prefix, retainMs: 0 })` and `close()` it (see [Cleanup](/packages/pg-dolly/guides/how-it-works#cleanup)).
