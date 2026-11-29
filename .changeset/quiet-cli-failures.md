---
"genever": patch
---

The CLI prints a failure the user caused (an invalid schema, an input that can't be read or parsed, an edited output, a bad `--typed-min-items` or `--fetch-host`, a failed `--ci` check) as what to do and the error behind it, without a stack trace, and exits with code 1. Any other error still prints its stack trace.

The README now says that `--manifest`, like `--signed`, refuses to overwrite an output edited by hand, and that `--force` overwrites it with either.
