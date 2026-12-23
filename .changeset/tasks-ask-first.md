---
"turbo-lifecycle": minor
---

`turbo.json` is only written with the new `--write` flag. A command without it used to write on your machine. It now writes nothing there, and fails if a file is out of date with `lifecycle.json`, with a message that ends with how to write it. Add `--write`:

```sh
turbo-lifecycle --write
```

Checking used to be the default in CI and writing anywhere else, so the same command did different things on different machines. It now checks everywhere. In CI, a command without a flag still checks, and `--no-check` and `--no-ci` still write. The exception is `--dry-run` without `--check`, which used to check in CI and now prints which files would change and passes. Add `--check` if CI relied on it. `--write` fails together with `--check` or `--ci`.

For one command that writes on your machine and checks in CI, end it with `$(test -n "$CI" || echo --write)` in a POSIX shell.
