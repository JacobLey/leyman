---
"find-import": patch
---

The README's example reads `content` and `filePath` from `findImport`'s result without allowing for `null`, which fails to compile under `strict`; it now uses optional chaining.
