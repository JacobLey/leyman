---
"@leyman/framework": minor
---

- A check that finds nothing to check is reported as skipped, with the reason, rather than passing: `versions`, `eslint-config`, `check-package`, `tsconfig`, `coverage` and `images-pinned`. A skipped check still doesn't hold its tier back.
- `images-pinned` also reads the `image` of each `devcontainer.json`.
