---
"nx-lifecycle": major
---

`nx` and `@nx/devkit` are peer dependencies, for Nx 22, 23 and 24, rather than regular ones. nx-lifecycle now runs with the Nx of your workspace, where one on another version used to get a second Nx installed, which built the project graph for the plugin. Add `@nx/devkit` to the workspace root if it isn't there, at the same version as `nx`.
