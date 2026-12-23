---
"nx-lifecycle": major
---

`nx-lifecycle explain --config-file x` explains that file when `nx.json` registers the plugin too. It used to be ignored, even if it didn't exist. Without the flag, `explain` still uses the options of the plugin, or else `lifecycle.json`.
