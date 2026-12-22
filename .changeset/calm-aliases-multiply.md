---
"genever": patch
---

Two mistakes in the input print what is wrong rather than a stack trace. A `--cwd` that doesn't exist fails with `Invalid --cwd`, and a YAML document whose aliases multiply past the `yaml` package's limit throws a `GeneverUnsupportedError`, which was a `ReferenceError`.
