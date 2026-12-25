---
"populate-files": patch
---

When several files can't be overwritten, `populateFiles` fails for the first one in the order given. It could be any of them, depending on which was read first.
