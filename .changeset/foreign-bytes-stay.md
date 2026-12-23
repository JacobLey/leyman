---
"populate-files": patch
---

A signed file with bytes that aren't UTF-8 in a manual section, such as text saved as Latin-1, is refused with a `PopulateFilesOwnershipError` (reason `malformed`). Regenerating it used to replace each of those bytes with `U+FFFD`. Save the file as UTF-8 to keep the section. `force` overwrites it, and drops what the section held.
