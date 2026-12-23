---
"barrelify": major
---

Barrel files are only written with the new `--write` flag. A command without it used to write on your machine. It now writes nothing there, and fails if a barrel is out of date, with a message that ends with how to write it. Add `--write`:

```sh
barrelify --write
```

Checking used to be the default in CI and writing anywhere else, so the same command did different things on different machines. It now checks everywhere. In CI, a command without a flag still checks, and `--no-check` and `--no-ci` still write. The exception is `--dry-run` without `--check`, which used to check in CI and now prints what would change and passes. Add `--check` if CI relied on it.

For one command that writes on your machine and checks in CI, end it with `$(test -n "$CI" || echo --write)` in a POSIX shell. Or pass the new `--unsafe-check-in-ci`, which brings back the old default. It fails together with `--write`, `--check` or `--ci`, and so do `--write` and `--check` together.

`barrelify()` checks by default too. It used to write wherever it ran, and now rejects with the new `BarrelifyCheckError`, whose `files` are the barrels that are out of date. Pass `check: false` to write them. A call with `dryRun: true` works as before.
