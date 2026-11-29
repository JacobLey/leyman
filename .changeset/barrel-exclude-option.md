---
"barrelify": minor
---

Add `exclude` (`--exclude`): globs, relative to `cwd`, of files to leave out of barrels, such as `'**/*.test.tsx'` so test files beside components aren't exported. A matched subdirectory index file leaves that subdirectory out of a `subdirectories` barrel. `ignore` is unchanged: it skips index files (they aren't rewritten), and doesn't change what barrels export.
