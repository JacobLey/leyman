---
"barrelify": minor
---

- Add `exclude` (`--exclude`): globs, relative to `cwd`, of files to leave out of barrels, such as `'**/*.test.tsx'`. A matched subdirectory index file leaves that subdirectory out of a `subdirectories` barrel. `ignore` is unchanged.
