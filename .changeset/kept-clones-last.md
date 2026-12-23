---
"pg-dolly": patch
---

`keep()` takes effect at once. A clone kept by a run that was killed before `close()` used to be dropped by the next run.
