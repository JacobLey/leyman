---
"nx-lifecycle": major
---

A binding whose target no project has fails, in the plugin, the executor and the command, where it was a warning. It is usually a typo, which leaves the target out of its stage. `allowUnusedBindings: true` (`--allow-unused-bindings`) accepts it, for bindings that cover targets projects add later. It replaces the plugin's `warnUnusedBindings: false`, which now fails and says so.
