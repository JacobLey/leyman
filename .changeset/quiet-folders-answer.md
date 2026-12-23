---
"xenever": patch
---

The `xenever` command prints what is wrong rather than a stack trace for a `--cwd` that doesn't exist (`Invalid --cwd`), a `--manifest` file that isn't a valid manifest (`Invalid --manifest`), and an output or manifest path that can't be read or written, such as a directory.
