---
"pg-dolly-schema": minor
---

- Export `PopulateFilesCheckError` (populate-files' class), which `snapshotSchema()` rejects with when the file is stale, so `instanceof` works without installing `populate-files`.
