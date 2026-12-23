---
"@leyman/nx-plugin": minor
---

The `init` generator sets nx-lifecycle's `allowUnusedBindings`, as it binds every target before any project has it, in place of `warnUnusedBindings`, which nx-lifecycle 2 removed. A workspace that pins nx-lifecycle 1 needs version 2 before running `init`.
