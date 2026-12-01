---
"@leyman/check-package": minor
---

- When every Node.js version `engines.node` allows can `require()` an ES module (`>=22.12.0` or `^20.19.0`), no profile checks the `node10` resolution or reports a `require` that resolves to ESM.
- Check each peer range against the ranges the package's runtime dependencies declare for the same peer. A peer range allowing versions outside them is reported with both ranges, e.g. `typescript: *` beside typescript-eslint's `>=4.8.4 <6.1.0`.
- Peer ranges are read from the packed `package.json`, with `workspace:` and `catalog:` versions resolved as pnpm publishes them.
- With pnpm, a matching `peerDependencyRules.allowedVersions` entry (`"<dependency>><peer>": "<range>"`) counts as declared, and is printed as a suggestion so the exception stays visible.
