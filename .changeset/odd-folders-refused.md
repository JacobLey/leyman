---
"parse-cwd": patch
---

A `cwd` that is neither a path nor a URL, such as a number, is refused with a `TypeError`. It used to be ignored, and `process.cwd()` returned in its place. A `URL` of another realm or library, such as jsdom's, now works, where it was ignored too.
