---
"@leyman/nx-plugin": patch
---

`leyman-portable-coverage store` deletes the V8 coverage files c8 could report nothing from: those covering only Node.js builtins, and dependencies in `node_modules` without a source map. A test that starts a worker thread per case writes one file for each, which kept cached test results far larger than their coverage.
