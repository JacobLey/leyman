# Upgrading barrelify

## 3.0

The changes are in order of how easy each is to miss. Everybody meets the last one, as barrels are only written when you ask for it.

### A dry run no longer checks in CI

`--dry-run` without `--check` used to check in CI. It now writes nothing, and passes.

This is for you if CI relied on it to fail on a barrel that is out of date. Add `--check`. A call of `barrelify()` with `dryRun: true` still returns the barrels that would change.

### A line that barrelify doesn't write fails

Everything below the marker of a barrel is replaced. A line that barrelify doesn't write itself, such as `export const version = 1;`, `export { default as Foo } from './foo.js';` or a comment, used to be erased with it. barrelify now fails, naming each file and line, before writing anything.

This is for you if you added the marker to an `index.ts` that has more in it than `export * from` lines, or you relied on barrelify to clean up a barrel, such as one left with the markers of a merge conflict. Move what you want to keep to another file in the directory, which the barrel then exports, and delete the rest. To keep the file as it is, remove the marker and maintain it by hand.

Barrels that an earlier version wrote are accepted, and so is an export of a file that is gone, which is just removed. A type-only export with double quotes or without a semicolon, as a formatter may write it, now stays type-only. It used to become `export *`.

### A marker with no effect fails

A marker that isn't exactly `// AUTO-BARREL` or `// AUTO-BARREL subdirectories`, such as `//AUTO-BARREL`, or that isn't the first line of the file, used to be ignored, so the file was never updated. barrelify now fails, naming the file and line.

This is for you if you have such a file. Correct the marker, or move it to the first line, above any other comment, and the file is a barrel from then on. If the file is written by hand, remove the marker.

### Finding no barrel fails

barrelify used to pass when there was no barrel at all, so a wrong `--cwd`, or a marker that was lost, looked the same as barrels that are up to date. It now fails, and `barrelify()` rejects with a `BarrelifyNoBarrelsError`.

This is for you if one script runs barrelify in every package, with or without barrels. Add `--unsafe-allow-none` (`unsafeAllowNone: true`) to it. It is `unsafe` because a wrong directory passes too.

### The command `barrel` is gone

The command is only named `barrelify`. The second name, `barrel`, is somebody else's package on npm, and `npx barrel` downloads that one in a project where barrelify isn't installed.

This is for you if a script runs `barrel` or `barrelify barrel`. Run `barrelify` with the same flags instead. That goes for `npx` too: `npx barrel` now always looks for the other package, so it needs the full name, `npx barrelify`.

### Barrels are only written with `--write`

The command used to check only in CI, and now checks everywhere, so one that writes barrels on your machine fails there until you add `--write`. The error says so. In CI, a command without a flag keeps checking, and one with `--no-ci` or `--no-check` keeps writing, as those flags still work.

`barrelify()` used to write wherever it ran, and now rejects with a `BarrelifyCheckError` when a barrel is out of date. Pass `check: false` to keep writing.

For one command that does both, see [Usage](https://www.npmjs.com/package/barrelify#usage). `--unsafe-check-in-ci` (`unsafeCheckInCi: true`) brings back the command's old default. It is meant for migrating, and is `unsafe` because what the same command does then depends on where it runs.
