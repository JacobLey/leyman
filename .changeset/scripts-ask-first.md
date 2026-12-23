---
"pg-dolly-schema": minor
---

`schema.sql` is only written with the new `--write` flag. A command without it used to write on your machine. It now writes nothing there, and fails if the file is out of date, with a message that ends with how to write it. Add `--write`:

```sh
pg-dolly-schema --migrate 'drizzle-kit migrate' --write
```

Checking used to be the default in CI and writing anywhere else, so the same command did different things on different machines. It now checks everywhere. In CI, a command without a flag still checks, and `--no-check` and `--no-ci` still write. `--write` fails together with `--check` or `--ci`.

For one command that writes on your machine and checks in CI, end it with `$(test -n "$CI" || echo --write)` in a POSIX shell.

`snapshotSchema()` changed the same way: `check` defaults to `true`, and only `check: false` writes the file.
