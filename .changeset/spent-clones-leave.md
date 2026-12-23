---
"pg-dolly": minor
---

A clone can be dropped before `close()`, with `database.drop()` or `await using`, to free its disk space: about 8 MB each, held until the run closes. It leaves a clone that was kept, so it can follow every test.
