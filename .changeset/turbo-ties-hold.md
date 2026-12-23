---
"turbo-lifecycle": minor
---

A `dependsOn` entry of yours on an anchor or hook, such as `"dependsOn": ["build:run"]` in a `serve` task that isn't bound, now fails, naming the task and file. So does one on a stage that is no longer in `lifecycle.json`. turbo-lifecycle used to delete such entries, so the task ran without what it was told to wait for. Depend on the stage instead (`build`), or remove the entry. Entries that an earlier run deleted are gone, so check for tasks that lost a dependency they need.
