---
"@leyman/eslint-config": patch
---

The README says how tests import the code they test (by the package's name, or a `package.json` subpath import of the built files), how a CLI's `bin.mjs` carries the shebang and loads the built CLI, that without `files` in `package.json` tests count as published code, and the Node.js version the config itself runs on.
