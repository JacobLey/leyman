---
"populate-files": major
---

`populateFile` with `clean` (or `unsafeCleanUnlisted`), and `manifestInputs` without a `manifest`, reject with a `TypeError`. Both were ignored, so stale files stayed and inputs weren't recorded, without a sign of it. Leave the option out, or use `populateFiles` to clean and pass `manifest` to record the inputs.
