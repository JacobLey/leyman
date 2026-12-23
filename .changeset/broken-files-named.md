---
"@leyman/framework": minor
---

`leyman-framework audit` says which file it can't use, and what is wrong with it, without a stack trace: invalid JSON or YAML, a `packages` that isn't a list, a `--cwd` with no `package.json`, or npm's registry out of reach. An invalid `pnpm-workspace.yaml` is refused too, where it used to be read as far as it went, which could report a tier the repository doesn't meet. `audit()` rejects with the new `AuditError` for each.
