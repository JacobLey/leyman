---
"@leyman/framework": patch
---

The `coverage` check reads every c8 config c8 itself reads: `.c8rc`, `.c8rc.json`, `.nycrc` and `.nycrc.json`, and `package.json`'s `c8` key, at the root of a workspace and in the directories between it and each package, not only in the packages. A root `.c8rc` that lowered a threshold used to pass.
