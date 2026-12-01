---
"xenever": patch
---

- The CLI prints a failure the user caused (an invalid XSD, an unreadable file, an edited output, a bad `--catalog` or `--ordered`, a failed `--ci` check) without a stack trace, and exits with code 1.
- An `ordered` name matching no complex type with child elements throws `XeneverOptionError` rather than a `TypeError`, and suggests names with the same local name.
