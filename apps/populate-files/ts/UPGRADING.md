# Upgrading populate-files

## 3.0

The changes are in order of how easy each is to miss. Everybody meets the last one, as files are only written when you ask for it.

### A dry run no longer checks in CI

`dryRun: true` without `check` used to check in CI. It now only returns what would be written, and passes.

This is for you if CI relied on such a call to fail on files that are out of date. Add `check: true`.

### Object content that JSON would lose fails

Object content rejects with a `TypeError` when JSON would lose part of it. The error names the file and says where the value is, such as `content.servers[1].port`.

This is for you if a file holds `{}` where you passed a `Map`, a `Set`, a `Blob` or a promise, or `null` where you passed `NaN` or an `undefined` item of an array. Functions, errors, typed arrays, and other instances of a class with no properties of their own fail too. [Object content](https://www.npmjs.com/package/populate-files#object-content) in the README lists what is refused.

Convert the value to what the file should hold. To write what 2.x did, pass `JSON.stringify(content, null, 2)` as the content. It isn't formatted with your project's config then, since it is a string.

### `clean` with `populateFile`, and `manifestInputs` without a `manifest`, fail

Both did nothing, and are now a `TypeError`.

`populateFile` never removed a file, as it doesn't know which others to keep. If you passed it `clean` (or `unsafeCleanUnlisted`), leave the option out, or write the files with one call to `populateFiles`, which does remove the ones that are no longer generated.

`manifestInputs` are only recorded in a manifest. If a file has them and the call has no `manifest` option (`--manifest`), pass one, or leave them out.

### Files are only written with `check: false`

`check` used to default to whether the script runs in CI, and is now on everywhere. A script that writes files on your machine fails there with a `PopulateFilesCheckError` until it says when to write:

- `check: isCI` keeps what it did, with `isCI` from [`ci-info`](https://www.npmjs.com/package/ci-info), as in [Usage](https://www.npmjs.com/package/populate-files#usage).
- `check: false` always writes, for a script that never runs in CI, or has to write there.

`unsafeCheckInCi: true` also keeps the old default, without importing anything. It is meant for migrating, and is `unsafe` because what the same call does then depends on where it runs.

In CI, a script that doesn't pass `check` keeps checking, and one that passes `check: false` keeps writing.

## 2.0

### `clean` needs a `manifest`

`clean` without a `manifest` used to remove every file in `targetDir` that a run didn't write, which with the default `targetDir` of `.` meant the whole project. It now throws a `TypeError`. The Go module changed in the same way in 0.2.0.

Add a `manifest`. The first run adopts every file that is already up to date, without `force`, and from then on `clean` only removes files it wrote. Or pass `unsafeCleanUnlisted: true` to keep the old behavior on a directory that holds nothing but generated files.
