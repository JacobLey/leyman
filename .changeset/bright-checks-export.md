---
"pg-dolly-schema": minor
---

Export `PopulateFilesCheckError`, which `snapshotSchema()` rejects with when the file is stale, so `instanceof` works without installing `populate-files`. It is populate-files' own class, re-exported.
