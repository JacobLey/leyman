---
"xenever": minor
---

xenever only writes its output file with the new `--write` flag. A command without it used to write on your machine. It now writes nothing there, and fails if the file is out of date, with a message that ends with how to write it. Add `--write`:

```sh
xenever schemas/order.xsd --write
```

`xeneverFile` only writes with `check: false`. It used to write unless `check` was `true`, in CI too, and now rejects with a `PopulateFilesCheckError` when the file is out of date.

The command used to check in CI and write anywhere else, so it did different things on different machines. It now checks everywhere. In CI, a command without a flag still checks, and `--no-check` and `--no-ci` still write. The exception is `--dry-run` without `--check`, which used to check in CI and now prints the path of a file it would change and passes. `--write` fails together with `--check` or `--ci`.

For one command that writes on your machine and checks in CI, end it with `$(test -n "$CI" || echo --write)` in a POSIX shell.
