---
"nx-lifecycle": patch
---

- Stage, hook and anchor targets declare no `outputs`, so a bound target no longer hashes its own project's last build through them and builds every change twice.
- Files it writes are formatted with the workspace root's Biome or Prettier config, not the one found from the current directory.
- A binding named after a stage or hook, or to a hook that doesn't exist, fails saying what to change; the latter lists the hooks it can name. A stage with hooks is called a "stage", not a "base hook".
- The CLI's `--help` lists `--config-file` and `--dry-run` beside `--configFile` and `--dryRun`.
