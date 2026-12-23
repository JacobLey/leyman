---
"genever": minor
---

genever only overwrites its own files. `genever config.json` replaced a hand-written `config.ts` beside it. An output with content genever didn't write now fails with a `PopulateFilesOwnershipError`, unless `--force` (or `force: true`). An output that is the input, or a file it references, always fails, with a `GeneverOutputError`.

`genever schema.json -o -` prints the types, and writes nothing.
