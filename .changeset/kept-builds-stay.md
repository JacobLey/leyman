---
"nx-lifecycle": patch
---

Fail rather than erase a `project.json` target with the name of a stage or hook the first time the lifecycle is written, such as a `build` with its own `dependsOn` and `inputs`.
