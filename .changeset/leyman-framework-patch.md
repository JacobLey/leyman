---
"@leyman/framework": patch
---

- The `coverage` check reads every config c8 reads (`.c8rc`, `.c8rc.json`, `.nycrc`, `.nycrc.json` and `package.json`'s `c8` key), at the workspace root and each directory down to a package, so a root `.c8rc` lowering a threshold fails.
