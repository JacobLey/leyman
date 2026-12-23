---
"populate-files": patch
---

A file that only has `\r\n` line breaks where the content has `\n` is up to date, so a check passes in a Windows checkout with `core.autocrlf`, and signed files and the manifest aren't rewritten there on every run. Content that has `\r\n` itself, and content given as bytes, must still match exactly.

A failed check of a file with long lines, like minified JSON, shows the part of the line that differs. It used to show the first 60 characters of both, even when they were the same.
