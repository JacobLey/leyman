---
"@leyman/check-package": minor
---

`UPGRADING.md` is one of the paths that are never published by default, like `CHANGELOG.md`, for notes on moving between versions that the README links in the repository. A package that has the file no longer needs `--not-published UPGRADING.md`. One that publishes it is now reported: take it out of `files`, or accept the problem with `--accept`.
