---
"nx-lifecycle": major
---

The executor and the command fail on a `dependsOn` entry of yours on a stage or hook that is no longer configured, and name its project and target. After renaming the stage `build` to `make`, they used to delete `"dependsOn": ["build"]` from a `serve` target, which then ran without waiting for anything. Depend on the new stage, or remove the entry.
