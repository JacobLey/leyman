---
"nx-lifecycle": patch
---

A binding to a hook that doesn't exist now lists the hooks it can name, and a binding to a stage that has hooks says "stage", as the README does, rather than "base hook". The CLI's `--help` lists `--config-file` and `--dry-run`, the forms the README uses, beside `--configFile` and `--dryRun`. The README no longer names an Nx version that had drifted from `package.json`.
