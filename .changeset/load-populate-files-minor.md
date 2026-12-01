---
"load-populate-files": minor
---

- Add `LoadPopulateFilesError`, thrown when the config module is missing (`Config file not found: <path>`), has no default export, default-exports a function, or isn't a valid config.
- An invalid config names every invalid entry and its problem, e.g. `- [1].filePath: must have required property 'filePath'`.
- The CLI prints these errors, a failed `--ci` check and a file it won't overwrite without `--force` without a stack trace, and exits with code 1.
