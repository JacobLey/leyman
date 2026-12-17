---
"@leyman/nx-plugin": patch
---

`check-package` hashes `pnpm-workspace.yaml` and `pnpm-lock.yaml`: the catalog ranges `pnpm pack` writes, pnpm's peer exceptions, and the installed versions of the dependencies whose peer ranges it checks. A catalog bump or a moved peer exception reran nothing before, so a cached pass could hide a new problem.
