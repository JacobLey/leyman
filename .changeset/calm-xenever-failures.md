---
"xenever": patch
---

The CLI prints a failure the user caused (an invalid XSD, a file that can't be read, an edited output, a bad `--catalog`, a failed `--ci` check) as what to do and the error behind it, without a stack trace, and exits with code 1. Any other error still prints its stack trace.
