---
"@leyman/eslint-config": patch
---

`ajv` is no longer a dependency. The `package.json` passed to the config is checked as strictly without it, and the error names every problem on one line: `Not a valid package.json file: name is missing, engines.node must be a string`.
