---
"genever": minor
---

genever only writes its output file with the new `--write` flag. A command without it used to write on your machine. It now writes nothing there, and fails if the file is out of date, with a message that ends with how to write it. Add `--write`:

```sh
genever user.json --name User --write
```

`geneverFile` only writes with `check: false`. It used to write unless `check` was `true`, in CI too, and now rejects with a `PopulateFilesCheckError` when the file is out of date.

The command used to check in CI and write anywhere else, so it did different things on different machines. It now checks everywhere. In CI, a command without a flag still checks, and `--no-ci` still writes. The exception is `--dry-run` without `--ci`, which used to check in CI and now prints the path of a file it would change and passes. `--check` is another name for `--ci`, and `--write` fails together with either. `--output -` still prints the types.

For one command that writes on your machine and checks in CI, end it with `$(test -n "$CI" || echo --write)` in a POSIX shell.
