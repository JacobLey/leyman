---
"@leyman/nx-plugin": minor
---

Fail `tsc` when `dist/` isn't a finished build of `src/`, with the new `leyman-check-dist`. Two builds of a package at once empty each other's `dist/`, and Nx cached the half that was left as a success.
