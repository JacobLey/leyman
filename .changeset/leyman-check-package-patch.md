---
"@leyman/check-package": patch
---

- The published-files check no longer reports what npm and pnpm never pack (`.npmrc`, `node_modules`, lockfiles), and never publishes `.github` or `pnpm-workspace.yaml` by default. A package that is its own repository no longer needs `--not-published` for them.
