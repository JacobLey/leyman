---
"parse-cwd": patch
---

A directory given as a `file:` URL (a `URL` or a string) resolves without its trailing slash, the same string as the path form gives, rather than keeping the slash. The README now says that a `URL` must be a `file:` URL and that any other string is a path.
