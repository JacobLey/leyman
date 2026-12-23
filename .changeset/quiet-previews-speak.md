---
"load-populate-files": patch
---

`--dry-run` prints each file that would be created, changed or removed, and why (`file-not-exist`, `content-changed` or `stale-file`). It printed nothing, so a preview looked the same whatever a run would do.
