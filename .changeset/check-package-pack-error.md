---
"@leyman/check-package": minor
---

`checkPackage` rejects with the new `CheckPackagePackError` when packing fails (the package manager isn't installed, or its `pack` exits with an error), with the `execFile` error as its `cause`, rather than with that raw error. The CLI prints the message of any `CheckPackageError`, such as no lockfile found, without a stack trace.
