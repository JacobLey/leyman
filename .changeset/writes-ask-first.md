---
"populate-files": major
---

Files are only written with `check: false`. A script that calls `populateFile()` or `populateFiles()` without `check` used to write on your machine. It now fails there with a `PopulateFilesCheckError` if a file is out of date, and the message says how to write it.

`check` used to default to whether the script runs in CI, so the same call wrote files on one machine and threw on another. It is now on everywhere. For a script that writes on your machine and checks in CI, say so with `isCI` from `ci-info`:

```ts
await populateFiles(files, { check: isCI });
```

Or pass the new `unsafeCheckInCi: true`, which brings back the old default. Passing it together with `check` rejects with a `TypeError`.

In CI, a call without `check` still checks, and `check: false` still writes. The exception is `dryRun: true` without `check`, which used to check in CI and now only returns what would be written. Add `check: true` if CI relied on it.
