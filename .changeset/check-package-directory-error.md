---
"@leyman/check-package": minor
---

A missing package directory, or a `package.json` that's missing or isn't a JSON object, rejects with the new `CheckPackageDirectoryError` (a `CheckPackageError`), rather than a plain error, so the CLI prints its message without a stack trace.
