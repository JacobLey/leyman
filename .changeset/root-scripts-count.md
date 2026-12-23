---
"@leyman/nx-plugin": patch
---

A change to a package's `bin.mjs`, or any other script or `.d.ts` file at its root, now reruns the package's own tasks and its dependents'. The `package-files` and `dependency-files` inputs named them with a glob Nx matches nothing with, so a cached result outlived the change. Expect one run without cache hits, which may bring up a problem the cache was hiding.
