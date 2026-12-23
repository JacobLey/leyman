---
"genever": patch
---

Three mistakes in the input print what is wrong rather than a stack trace. A `--cwd` that doesn't exist fails with `Invalid --cwd`, a `--manifest` file that isn't a valid manifest with `Invalid --manifest`, and a YAML document whose aliases multiply past the `yaml` package's limit throws a `GeneverUnsupportedError`, which was a `ReferenceError`.
