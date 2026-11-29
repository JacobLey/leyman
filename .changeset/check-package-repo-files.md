---
"@leyman/check-package": patch
---

The published-files check no longer reports what npm and pnpm never pack, even when `files` lists it (`.npmrc`, `node_modules` and the lockfiles `package-lock.json`, `pnpm-lock.yaml`, `yarn.lock` and `bun.lockb`), and `.github` and `pnpm-workspace.yaml` join the paths never published by default. A package that is its own repository no longer needs `--not-published` for its repository's files.
