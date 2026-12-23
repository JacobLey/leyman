---
"populate-files": patch
---

A file at the path of the `manifest` rejects with a `TypeError`, like a file listed twice. Both were written to it. format-file is only loaded for object content and manifests, so calls that write text start faster.
