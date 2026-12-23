---
"nx-lifecycle": major
---

The executor and the `nx-lifecycle` command only write files when asked to. A run without an option used to write on your machine. It now writes nothing there, and fails if `nx.json` or a `project.json` is out of date, with a message that ends with how to update them:

```sh
nx-lifecycle --write                    # the command
nx run workspace:lifecycle --no-check   # the executor, or "check": false in its options
```

Checking used to be the default in CI and writing anywhere else, so the same target did different things on different machines. It now checks everywhere. In CI, a run without an option still checks, and `check: false`, `--no-check` and `--no-ci` still write. The exception is `dryRun: true` (`--dry-run`) without `check`, which used to check in CI and now lists the files it would write and passes. Add `check: true` (`--check`) if CI relied on it.

For one command that writes on your machine and checks in CI, end it with `$(test -n "$CI" || echo --write)` in a POSIX shell. An executor's options can't do that, so it takes the new `"unsafeCheckInCi": true`, which brings back the old default, in the config file too. The command has it as `--unsafe-check-in-ci`. It fails together with `check`, `--write`, `--check` or `--ci`, and so do `--write` and `--check` together.

The plugin is unaffected, since it writes no files.
