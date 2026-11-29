---
"load-populate-files": minor
---

Add `LoadPopulateFilesError`, thrown when the config module is missing (`Config file not found: <path>`, no longer `JS file not found`), has no default export, default-exports a function, or isn't a valid config. Each problem is now reported at its entry (`- [1].filePath: must have required property 'filePath'`), rather than as both branches of an object-or-array schema, and every invalid entry is named.

The CLI prints these errors, a failed `--ci` check and a file it won't overwrite without `--force` as what to do and the error behind it, without a stack trace, and exits with code 1.

The README no longer says a config module must be compiled: Node 24 runs a `.ts` config directly when its TypeScript can be erased.
