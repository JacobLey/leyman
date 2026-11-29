---
"@leyman/framework": minor
---

A check that finds nothing of what it checks is skipped, with the reason in the report, rather than shown as passing: `versions` with no framework package installed (a fresh clone) or none depended on, `eslint-config`, `check-package` and `tsconfig` with no package that has a `tsconfig.json`, `coverage` when nothing runs c8, and `images-pinned` with no image in `.devcontainer`. As before, a skipped check doesn't hold its tier back. `images-pinned` also reads the `image` of each `devcontainer.json`.
