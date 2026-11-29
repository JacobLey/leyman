---
"nx-lifecycle": patch
---

The stage, hook and anchor targets declare no `outputs`. Nx gives a target named `build` or `prepare` that has none the outputs `{projectRoot}/dist` and similar, so a bound target hashing its dependencies' outputs (`dependentTasksOutputFiles`) hashed its own project's last build through the stage it runs after, and every change was built twice.
