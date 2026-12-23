---
"nx-lifecycle": major
---

The executor and the command fail on a `dependsOn` entry on an anchor or hook that they didn't write, such as `"dependsOn": ["build:run"]` in a `serve` target that isn't bound, and name its project and target. They used to delete it from the file, so the target ran without what it was told to wait for. Depend on the stage instead (`build`), or remove the entry.
