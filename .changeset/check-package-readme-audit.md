---
"@leyman/check-package": patch
---

Document in the README that the CLI also prints why and exits with 1 when the package directory or its `package.json` is missing, as `checkPackage` rejects with `CheckPackageDirectoryError`.
