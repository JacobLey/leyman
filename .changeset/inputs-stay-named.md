---
"genever": patch
---

`--ci` with a `--manifest` no longer passes when the output was generated from another input. The manifest entry records the input's path, so an entry written by an earlier version is out of date once: run genever without `--ci` to update it.
