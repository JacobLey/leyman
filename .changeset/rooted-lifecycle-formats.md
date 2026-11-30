---
"nx-lifecycle": patch
---

Format the files it writes with the workspace root's Biome or Prettier config, rather than the one found from the directory the command runs in.

A binding named after a stage or hook, and a binding to a hook that doesn't exist, now fail with an error saying what to change, instead of "Overlap in lifecycle hook and target" and "Hook for target ... not found".
