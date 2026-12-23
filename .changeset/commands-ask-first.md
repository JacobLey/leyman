---
"load-populate-files": major
---

Files are only written with the new `--write` flag. A command without it used to write on your machine. It now writes nothing there, and fails if a file is out of date, with a message that ends with how to write it. Add `--write`:

```sh
load-populate-files --file-path ./dist/file-content.js --write
```

Checking used to be the default in CI and writing anywhere else, so the same command did different things on different machines. It now checks everywhere. In CI, a command without a flag still checks, and `--no-check` and `--no-ci` still write. The exception is `--dry-run` without `--check`, which used to check in CI and now writes nothing and passes. Add `--check` if CI relied on it.

For one command that writes on your machine and checks in CI, end it with `$(test -n "$CI" || echo --write)` in a POSIX shell. Or pass the new `--unsafe-check-in-ci`, which brings back the old default. It fails together with `--write`, `--check` or `--ci`, and so do `--write` and `--check` together.

`loadAndPopulateFiles()` changed the same way: only `check: false` writes, and `unsafeCheckInCi: true` brings back the old default.
