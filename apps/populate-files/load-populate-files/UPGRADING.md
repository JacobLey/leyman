# Upgrading load-populate-files

## 3.0

The changes are in order of how easy each is to miss. Everybody meets the last one, as files are only written when you ask for it. 3.0 also runs on populate-files 3.0, whose [UPGRADING.md](https://github.com/JacobLey/leyman/blob/main/apps/populate-files/ts/UPGRADING.md) covers what your config module may pass.

### A dry run no longer checks in CI

`--dry-run` without `--check` used to check in CI. It now writes nothing, and passes.

This is for you if CI relied on it to fail on files that are out of date. Add `--check`.

### An unknown field of an entry fails

An entry of the config module with a field other than `filePath`, `content`, `signed` and `manifestInputs` fails with a `LoadPopulateFilesError` that names the entry and the field. It used to be ignored, so `sign: true` in place of `signed: true` wrote an unsigned file, which later runs overwrote with any edits in it.

This is for you if an entry has a typo, or a field of your own, such as a description. Correct the name, or leave the field out. A note about an entry can be a comment.

### Files are only written with `--write`

Checking used to be the default only in CI, and is now the default everywhere. A command that writes files on your machine fails there until you add `--write`, and says so. From code, pass `check: false`.

In CI, a command without a flag keeps checking, and one with `--no-ci` or `--no-check` keeps writing, as those flags still work.

For one command that does both, see [Usage](https://www.npmjs.com/package/load-populate-files#usage). `--unsafe-check-in-ci` (`unsafeCheckInCi: true`) brings back the old default. It is meant for migrating, and is `unsafe` because what the same command does then depends on where it runs.

## 2.0

### `--clean` needs `--manifest`

`--clean` without `--manifest` used to remove every file in `--target-dir` that wasn't generated, which with the default `--target-dir` of `.` meant the whole project. It now fails.

Add `--manifest` so `--clean` only removes files it wrote, or pass `--unsafe-clean-unlisted` to keep the old behavior on a directory that holds nothing but generated files.
