---
"@leyman/nx-plugin": patch
---

An unknown option now fails with `options/coverage/function is not an option. options/coverage takes: branches, functions, lines, statements`, rather than `options/coverage/function must NOT have additional properties`, which read as if `function` were the object. The README says that `biome` and `sync-injected` are never cached and why, and that a package becoming a workspace dependency needs `sync-injected` declared in its `project.json`.
