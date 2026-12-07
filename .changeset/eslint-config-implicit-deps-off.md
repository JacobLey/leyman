---
"@leyman/eslint-config": patch
---

Turn off `sonarjs/no-implicit-dependencies`. In a pnpm workspace it counts `pnpm-workspace.yaml`'s `packages` globs as dependency names, so one negated glob lets every import through, and it reads a `#` subpath import as an empty package name. `import-x/no-extraneous-dependencies` already checks each import against the package's own `package.json`.
